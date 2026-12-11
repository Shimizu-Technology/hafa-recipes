import { createElement, Fragment, useEffect, useRef, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The root screen when sign-in (Clerk) never loads (Dec 10): no endless spinner.
const f = vi.hoisted(() => ({
  loaded: false, user: null as string | null, secrets: new Map<string, string>(), disk: new Map<string, string>(),
  // @clerk/react's IsomorphicClerk.getOrCreateInstance(): one shared instance, made (and loaded) only when there's none.
  // A provider's effect cleanup lets go of it, after any provider rendered in the same commit has been handed it.
  loads: 0, status: "error", instance: null as object | null,
  appState: (_status: string) => {}, reachable: false, segments: ["(tabs)", "train"],
  write: async (): Promise<unknown> => undefined, toast: vi.fn(), fades: [] as number[], insets: [] as boolean[],
  // A workout in progress, as the training store says; and a fade held until the test lets it finish.
  active: false, holdFade: false, fadeDone: null as (() => void) | null,
}));
vi.mock("@clerk/expo", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }) => {
    const own = useRef<object | null>(null);
    own.current ??= f.instance ?? (f.loads++, f.instance = {});
    // Lets go of the instance only if it's still the one this provider was handed.
    useEffect(() => () => { if (f.instance === own.current) f.instance = null; }, []);
    return children;
  },
  useClerk: () => ({ status: f.loaded ? "ready" : f.status, signOut: vi.fn() }),
  useAuth: () => f.loaded
    ? { isLoaded: true, isSignedIn: !!f.user, userId: f.user, sessionId: f.user && `session-${f.user}`, getToken: async () => f.user }
    : { isLoaded: false, getToken: async () => null },
}));
vi.mock("react-native", () => {
  class Value { constructor(public value: number) {} setValue(value: number) { this.value = value; } }
  return {
    Platform: { OS: "ios" }, View: "View", ActivityIndicator: "ActivityIndicator", Pressable: "Pressable",
    Easing: { bezier: () => (t: number) => t },
    AppState: { currentState: "active", addEventListener: (_event: string, changed: (status: string) => void) => {
      f.appState = changed;
      return { remove() {} };
    } },
    Animated: { Value, View: "AnimatedView", timing: (value: Value, { toValue }: { toValue: number }) => ({
      start: (done: (result: { finished: boolean }) => void) => {
        f.fades.push(toValue);
        const finish = () => { value.setValue(toValue); done({ finished: true }); };
        if (f.holdFade) f.fadeDone = finish; else finish();
      },
      stop: () => {},
    }) },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("expo-router", () => {
  const Stack = ({ children }: { children: ReactNode }) => createElement("Stack", null, children);
  Stack.Screen = "StackScreen";
  Stack.Protected = ({ guard, children }: { guard: boolean; children: ReactNode }) => (guard ? children : null);
  return { Stack, useSegments: () => f.segments, router: { replace: vi.fn() } };
});
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {
  getItem: async (key: string) => f.disk.get(key) ?? null,
  setItem: async (key: string, value: string) => { f.disk.set(key, value); },
  removeItem: async (key: string) => { f.disk.delete(key); },
} }));
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: async (key: string) => f.secrets.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { f.secrets.set(key, value); },
  deleteItemAsync: async (key: string) => { f.secrets.delete(key); },
}));
vi.mock("@/lib/config", () => ({
  // pk_test_ + base64("clerk.example.test$")
  configuration: { clerkKey: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==", clerkEnvironment: "development", environment: "development" },
  checkAuthConfiguration: () => "",
}));
vi.mock("@/lib/use-first-foreground", () => ({ useFirstForeground: () => true }));
vi.mock("@/lib/font-files", () => ({ fontFiles: {} }));
vi.mock("expo-font", () => ({ useFonts: () => [true, null] }));
vi.mock("expo-splash-screen", () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
vi.mock("expo-status-bar", () => ({ StatusBar: "StatusBar" }));
vi.mock("expo-share-intent", () => ({ ShareIntentProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/constants/theme", () => ({ fonts: {} }));
vi.mock("@/components/reminders-provider", () => ({ RemindersProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/lib/sharing", () => ({ pendingShare: () => null }));
vi.mock("@/components/share-capture", () => ({ ShareCapture: () => null }));
vi.mock("@/components/native-share-session", () => ({ NativeShareAccountGuard: () => null }));
vi.mock("@/lib/private-device", () => ({ recoverPrivateDeviceCleanup: async () => {}, DamagedCleanupRecordError: class extends Error {} }));
vi.mock("@/lib/clerk-token-cache", () => ({ clerkTokenCache: undefined }));
vi.mock("@/components/logout-recovery-boundary", () => ({ LogoutRecoveryBoundary: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/lib/logout-recovery-native", () => ({ logoutRecovery: {} }));
vi.mock("@/components/signup-gate", () => ({ SignupGate: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/account-identity", () => ({ AccountIdentityProvider: ({ children }: { children: ReactNode }) => children }));
// The signed-in app, as far as this test goes: training, whose store's writes settle before a reload.
vi.mock("@/lib/context", async () => {
  const { useOfflineAccount, BannerShown } = await import("./offline-account");
  const { useContext } = await import("react");
  return { TrainingProvider: ({ children }: { children: ReactNode }) => {
    const session = useOfflineAccount();
    f.insets.push(useContext(BannerShown));
    useEffect(() => (session ? session.settles(() => f.write(), () => f.active) : undefined), [session]);
    return createElement("TrainingProvider", null, children);
  } };
});
vi.mock("@/components/ui", () => ({
  Screen: "Screen", Copy: "Copy", Notice: "Notice", Button: "Button", IconButton: "IconButton",
  ToastProvider: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  useColors: () => ({ background: "sand", action: "ink", text: "ink", surface: "white", border: "line", groupedBackground: "sand" }),
  useToast: () => f.toast,
}));

import Root from "../app/_layout";
import { createSignedInRecord, offlineBanner, offlineWaitMs } from "./offline-account";
import { createVerifiedIdentityCache } from "./enrollment-bootstrap";
import { logoutRecoveryKey } from "./logout-recovery";

const instance = "development:pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==";
const record = createSignedInRecord({
  getItemAsync: async (key) => f.secrets.get(key) ?? null,
  setItemAsync: async (key, value) => { f.secrets.set(key, value); },
  deleteItemAsync: async (key) => { f.secrets.delete(key); },
}, instance);
const disk = {
  getItem: async (key: string) => f.disk.get(key) ?? null,
  setItem: async (key: string, value: string) => { f.disk.set(key, value); },
  removeItem: async (key: string) => { f.disk.delete(key); },
};
let view: ReactTestRenderer | undefined;
const texts = () => JSON.stringify(view!.toJSON());
const titled = (title: string) => view!.root.findAll((node) => String(node.type) === "Screen" && node.props.title === title)[0];
const banner = () => view!.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityHint === "Checks sign-in again")[0];
async function open() {
  await act(async () => { view = create(createElement(Root)); });
}
async function goTo(...segments: string[]) {
  f.segments = segments;
  await act(async () => { view!.update(createElement(Root)); await vi.advanceTimersByTimeAsync(1); });
}
const checks = () => vi.mocked(fetch).mock.calls.length;
async function wait(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
/** As a session online leaves the phone: the saved account, and its identity as the API last answered it. */
async function signedInHereBefore(user = "first") {
  await record.save(user, `session-${user}`);
  await createVerifiedIdentityCache(disk).save(`${instance}:${user}`, `app-${user}`, () => true);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.loaded = false; f.user = null; f.secrets.clear(); f.disk.clear(); f.loads = 0; f.instance = null; f.status = "error";
  f.reachable = false; f.segments = ["(tabs)", "train"]; f.write = async () => undefined; f.toast = vi.fn(); f.fades = []; f.insets = [];
  f.active = false; f.holdFade = false; f.fadeDone = null;
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (!f.reachable) throw TypeError("Network request failed");
    return Response.json({ object: "environment" });
  }));
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("opens the saved account's training offline, under the banner, once sign-in hasn't loaded in time", async () => {
  await signedInHereBefore();
  await open();
  expect(view!.root.findAll((node) => String(node.type) === "ActivityIndicator")).toHaveLength(1);
  await wait(offlineWaitMs - 100);
  expect(texts()).not.toContain("TrainingProvider");
  await wait(100);
  expect(texts()).toContain("TrainingProvider");
  expect(texts()).toContain(offlineBanner);
  expect(view!.root.findAll((node) => String(node.type) === "StackScreen").map((node) => node.props.name)).not.toContain("sign-in");
  // The pages under it leave the top inset to it.
  expect(f.insets.at(-1)).toBe(true);
});

it("shows the plain screen with Try again, which really loads Clerk again, when nobody was signed in here", async () => {
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  expect(texts()).not.toContain("TrainingProvider");
  expect(f.loads).toBe(1);
  await act(async () => view!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Try again")[0].props.onPress());
  // A new provider after the old one has let go: Clerk loads again, then waits again.
  expect(f.loads).toBe(2);
  expect(titled("Can’t reach sign-in right now")).toBeUndefined();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
});

it("opens nothing offline for another Clerk instance, an unverified account, or a deleted account's sign-out left waiting", async () => {
  // Another instance's build saved it.
  await createSignedInRecord({ getItemAsync: async () => null, setItemAsync: async (key, value) => { f.secrets.set(key, value); },
    deleteItemAsync: async () => {} }, "production:pk_live_other").save("first", "session-first");
  await createVerifiedIdentityCache(disk).save(`${instance}:first`, "app-first", () => true);
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  await act(async () => view!.unmount());
  // This instance, but the API never verified who it is on this phone (or a device erase removed that).
  f.secrets.clear(); f.disk.clear();
  await record.save("first", "session-first");
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  await act(async () => view!.unmount());
  // Verified, but its deleted account's sign-out hasn't finished.
  await createVerifiedIdentityCache(disk).save(`${instance}:first`, "app-first", () => true);
  f.disk.set(logoutRecoveryKey(`${instance}:first`), "{}");
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  expect(texts()).not.toContain("TrainingProvider");
  await act(async () => view!.unmount());
  // Verified, but this phone's private data for it is still being cleaned up.
  f.disk.delete(logoutRecoveryKey(`${instance}:first`));
  f.disk.set(`hafa-workouts:device-cleanup:v1:${encodeURIComponent("app-first")}`, "{}");
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  expect(texts()).not.toContain("TrainingProvider");
  // Without either, it opens.
  f.disk.delete(`hafa-workouts:device-cleanup:v1:${encodeURIComponent("app-first")}`);
  await act(async () => view!.unmount());
  await open();
  await wait(offlineWaitMs);
  expect(texts()).toContain("TrainingProvider");
});

it("reloads Clerk from offline once sign-in answers, paced, and reopens offline at once while it loads", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  expect(banner().props.accessibilityHint).toBe("Checks sign-in again");
  expect(offlineBanner).toContain("Tap to check again.");
  // Still unreachable: back to the app, then a tap on the banner. Nothing reloads, nothing closes.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(checks()).toBe(2);
  f.reachable = true;
  // Checked by itself a moment ago: coming back again doesn't check again yet. A tap always does.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(checks()).toBe(2);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  await wait(1);
  expect(texts()).toContain("TrainingProvider");
  expect(texts()).toContain(offlineBanner);
  // Paced: coming back again at once doesn't reload; once the wait is over, the check while it's open does.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  await wait(61_000);
  expect(f.loads).toBe(3);
});

it("checks by itself while open, and when they come back to a tab from another page, within the pace", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  f.reachable = true;
  await wait(30_000);
  expect(f.loads).toBe(2);
  // Reopened offline (Clerk still loading). Away on a page and back to a tab: too soon after that reload.
  await wait(1);
  await goTo("settings");
  await goTo("(tabs)", "train");
  expect(f.loads).toBe(2);
  // Away until the wait is over (the check while open waits for a tab), then back: it reloads.
  await goTo("settings");
  await wait(61_000);
  expect(f.loads).toBe(2);
  await goTo("(tabs)", "library");
  expect(f.loads).toBe(3);
});

it("never reloads under a workout in progress, even on a tab: a tap says it waits, and it reloads once it's done", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.active = true;
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  await wait(30_000);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(checks()).toBe(0);
  expect(f.toast).toHaveBeenCalledWith(expect.stringContaining("after you finish it"), "info");
  // They finish it on the workout's page and come back to a tab.
  await goTo("training");
  f.active = false;
  await goTo("(tabs)", "train");
  expect(f.loads).toBe(2);
});

it("keeps a tap held for a workout even when earlier checks put the next one off", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  // A check by itself fails: the next one by itself waits.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(checks()).toBe(1);
  f.reachable = true;
  f.active = true;
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.toast).toHaveBeenCalledWith(expect.stringContaining("after you finish it"), "info");
  await goTo("training");
  f.active = false;
  await goTo("(tabs)", "train");
  expect(f.loads).toBe(2);
});

it("leaves a tap alone while Clerk's own load is still trying", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.status = "loading";
  await open();
  await wait(offlineWaitMs);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(checks()).toBe(0);
  expect(f.loads).toBe(1);
});

it("doesn't reload when Clerk loads by itself while sign-in is being checked", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  f.loaded = true;
  f.user = "first";
  await act(async () => { view!.update(createElement(Root)); });
  await act(async () => { answer(Response.json({ object: "environment" })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(texts()).not.toContain(offlineBanner);
});

it("doesn't reload under a workout in progress by itself, and does once they're back on a tab", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.segments = ["training"];
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  f.segments = ["(tabs)", "train"];
  await act(async () => { view!.update(createElement(Root)); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("rechecks after sign-in answers: a workout started meanwhile puts the reload off", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  f.segments = ["training"];
  await act(async () => { view!.update(createElement(Root)); });
  await act(async () => { answer(Response.json({ object: "environment" })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(texts()).toContain("TrainingProvider");
});

it("keeps training open, and doesn't reload, when a write under way fails", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.write = async () => { throw Error("disk full"); };
  await open();
  await wait(offlineWaitMs);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(f.toast).toHaveBeenCalledWith(expect.stringContaining("couldn’t be saved"), "error");
  expect(texts()).toContain("TrainingProvider");
  // Once it saves, the tap reloads.
  f.write = async () => undefined;
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("drops the banner and keeps the same training open when sign-in comes back for the same account", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  const training = view!.root.findAll((node) => String(node.type) === "TrainingProvider")[0];
  f.holdFade = true;
  f.loaded = true;
  f.user = "first";
  await act(async () => view!.update(createElement(Root)));
  // While the banner fades it keeps its room: the pages under it still leave the top inset to it.
  expect(f.fades).toEqual([0]);
  expect(texts()).toContain(offlineBanner);
  expect(f.insets.at(-1)).toBe(true);
  await act(async () => f.fadeDone!());
  expect(texts()).not.toContain(offlineBanner);
  expect(f.insets.at(-1)).toBe(false);
  expect(view!.root.findAll((node) => String(node.type) === "TrainingProvider")[0]).toBe(training);
  expect(await record.read()).toEqual({ instance, userId: "first", sessionId: "session-first" });
});

it("opens the other account's own training when sign-in comes back as someone else, and sign-in when nobody", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  const training = view!.root.findAll((node) => String(node.type) === "TrainingProvider")[0];
  f.loaded = true;
  f.user = "second";
  await act(async () => view!.update(createElement(Root)));
  // Keyed by the account: the first account's training closes, the second's opens fresh.
  expect(view!.root.findAll((node) => String(node.type) === "TrainingProvider")[0]).not.toBe(training);
  expect(await record.read()).toEqual({ instance, userId: "second", sessionId: "session-second" });
  f.user = null;
  await act(async () => view!.update(createElement(Root)));
  expect(texts()).not.toContain("TrainingProvider");
  expect(view!.root.findAll((node) => String(node.type) === "StackScreen").map((node) => node.props.name)).toContain("sign-in");
  expect(await record.read()).toBeNull();
});

it("counts sign-in as answering only on an OK JSON answer from the key’s own host", async () => {
  const { signInReachable } = await import("./offline-account");
  const key = "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==", transport = vi.fn(async () => Response.json({ object: "environment" }));
  expect(await signInReachable(key, transport as unknown as typeof fetch)).toBe(true);
  expect((transport.mock.calls[0] as unknown[])[0]).toBe("https://clerk.example.test/v1/environment?_is_native=1");
  expect(await signInReachable(key, (async () => new Response("Bad gateway", { status: 502 })) as typeof fetch)).toBe(false);
  expect(await signInReachable(key, (async () => new Response("<html>Sign in to Wi-Fi</html>", { status: 200 })) as typeof fetch)).toBe(false);
});
