import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The root screen when sign-in (Clerk) never loads (Dec 10): no endless spinner.
const f = vi.hoisted(() => ({
  loaded: false, user: null as string | null, secrets: new Map<string, string>(),
  // @clerk/react's IsomorphicClerk.getOrCreateInstance(): one shared instance, made (and loaded) only when there's none.
  // A provider's effect cleanup lets go of it, after any provider rendered in the same commit has been handed it.
  loads: 0, status: "error", instance: null as object | null,
  appState: (_status: string) => {}, appStates: new Set<(status: string) => void>(), network: (_state: { isConnected: boolean }) => {},
  reachable: false, insets: [] as number[], fades: [] as number[],
  segments: ["(tabs)", "(today)"], editing: false, saved: [] as string[], save: async () => {},
  toast: vi.fn(), banners: [] as boolean[], fading: null as null | ((result: { finished: boolean }) => void), holdFade: false,
}));
vi.mock("./dictation-fs", () => ({ sweepDictation: vi.fn(async () => undefined) }));
vi.mock("@clerk/expo", () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => {
    React.useRef(f.instance ?? (f.loads++, f.instance = {}));
    React.useEffect(() => () => { f.instance = null; }, []);
    return children;
  },
  useClerk: () => ({ status: f.loaded ? "ready" : f.status }),
  useAuth: () => f.loaded
    ? { isLoaded: true, isSignedIn: !!f.user, userId: f.user, sessionId: f.user && `session-${f.user}`, getToken: async () => f.user }
    : { isLoaded: false, getToken: async () => null },
}));
vi.mock("expo-router", () => {
  const Stack = ({ children }: { children: React.ReactNode }) => React.createElement("Stack", null, children);
  Stack.Screen = "StackScreen";
  Stack.Protected = ({ guard, children }: { guard: boolean; children: React.ReactNode }) => (guard ? children : null);
  return { Stack, useSegments: () => f.segments, ThemeProvider: ({ children }: { children: React.ReactNode }) => children, DarkTheme: { colors: {} }, DefaultTheme: { colors: {} } };
});
vi.mock("react-native-safe-area-context", async () => {
  const insets = { top: 47, bottom: 34, left: 12, right: 14 };
  const SafeAreaInsetsContext = React.createContext(insets);
  return { SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children, SafeAreaInsetsContext,
    useSafeAreaInsets: () => React.useContext(SafeAreaInsetsContext) };
});
vi.mock("react-native", () => {
  class Value { constructor(public value: number) {} setValue(value: number) { this.value = value; } }
  return {
    Platform: { OS: "ios" }, View: "View", useColorScheme: () => "light",
    AppState: { currentState: "active", addEventListener: (_event: string, changed: (status: string) => void) => {
      // Every listener hears it, as on the phone.
      f.appStates.add(changed);
      f.appState = (status) => { for (const listener of [...f.appStates]) listener(status); };
      return { remove() { f.appStates.delete(changed); } };
    } },
    Animated: { Value, View: "AnimatedView", timing: (value: Value, { toValue }: { toValue: number }) => ({
      start: (done: (result: { finished: boolean }) => void) => {
        f.fades.push(toValue);
        const finish = (result: { finished: boolean }) => { value.setValue(toValue); done(result); };
        if (f.holdFade) f.fading = finish; else finish({ finished: true });
      },
      stop: () => {},
    }) },
  };
});
vi.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: "GestureHandlerRootView" }));
vi.mock("@react-native-community/netinfo", () => ({ default: { addEventListener: (changed: typeof f.network) => {
  f.network = changed;
  changed({ isConnected: true });
  return () => {};
} } }));
vi.mock("expo-status-bar", () => ({ StatusBar: "StatusBar" }));
vi.mock("expo-font", () => ({ useFonts: () => [true, null] }));
vi.mock("expo-splash-screen", () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
vi.mock("expo-share-intent", () => ({ ShareIntentProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/lib/config", () => ({
  configuration: { clerkKey: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==", clerkEnvironment: "development", environment: "development" },
  checkAuthConfiguration: () => "",
}));
vi.mock("@/lib/clerk-token-cache", () => ({ clerkTokenCache: undefined }));
vi.mock("@/lib/device-secret", () => ({ secret: {
  getItemAsync: async (key: string) => f.secrets.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { f.secrets.set(key, value); },
  deleteItemAsync: async (key: string) => { f.secrets.delete(key); },
} }));
vi.mock("@/lib/offline-account", () => import("./offline-account"));
vi.mock("@/lib/context", () => ({ BabyProvider: ({ children }: { children: React.ReactNode }) => React.createElement("BabyProvider", null, children) }));
vi.mock("@/components/signup-gate", () => ({ SignupGate: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/account-gate", () => ({ AccountGate: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/space-boundary", async () => {
  const { useSafeAreaInsets } = await import("react-native-safe-area-context");
  const { BannerShown, useSaveBeforeReload } = await import("./offline-account");
  function InsetProbe() { f.insets.push(useSafeAreaInsets().top); f.banners.push(React.useContext(BannerShown)); return null; }
  function Editor() { useSaveBeforeReload(() => f.save()); return null; }
  return { SpaceBoundary: ({ children }: { children: React.ReactNode }) => <><InsetProbe />{f.editing && <Editor />}{children}</> };
});
vi.mock("@/components/offline-banner", () => import("../components/offline-banner"));
vi.mock("@/components/notification-response-handler", () => ({ NotificationResponseHandler: () => null }));
vi.mock("@/components/labor-alert-watcher", () => ({ LaborAlertWatcher: () => null }));
vi.mock("../components/news-runner", () => ({ NewsRunner: () => null }));
vi.mock("../components/record-menu", () => ({ HeldDeletes: () => null }));
vi.mock("@/components/birth-sync-runner", () => ({ BirthSyncRunner: () => null }));
vi.mock("@/lib/use-share-session", () => ({ ShareSessionGuard: () => null }));
vi.mock("@/components/stock-share-boundary", () => ({ StockShareBoundary: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/share-capture", () => ({ ShareCapture: () => null }));
vi.mock("../components/organize-waiting", () => ({ OrganizeRunner: () => null }));
vi.mock("@/lib/fonts", () => ({ fontFiles: {} }));
const ui = vi.hoisted(() => () => ({
  Button: "Button", Copy: "Copy", PressTarget: "PressTarget", easeOut: undefined, useToast: () => f.toast, Loading: "Loading", Notice: "Notice", Screen: "Screen",
  ToastProvider: ({ children }: { children: React.ReactNode }) => children, NativeHeaderContext: React.createContext(false),
  fonts: {}, palettes: { light: { background: "", text: "", tabBarBorder: "", action: "" }, dark: {} },
  useColors: () => ({ background: "sand", tile: "tile", border: "border", text: "ink", action: "ink" }),
}));
vi.mock("@/components/ui", ui);
vi.mock("../components/ui", ui);

import Root from "../app/_layout";
import { AppState } from "react-native";
import { createSignedInRecord, offlineBanner, offlineWaitMs } from "./offline-account";
import { createVault, type SecretStorage } from "./vault";

const instance = "development:pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==";
const secrets: SecretStorage = {
  getItemAsync: async (key) => f.secrets.get(key) ?? null,
  setItemAsync: async (key, value) => { f.secrets.set(key, value); },
  deleteItemAsync: async (key) => { f.secrets.delete(key); },
};
let view: ReactTestRenderer | undefined;
const texts = () => JSON.stringify(view!.toJSON());
const titled = (title: string) => view!.root.findAll((node) => String(node.type) === "Screen" && node.props.title === title)[0];
async function open() {
  await act(async () => { view = create(<Root />); });
}
async function wait(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function signedInHereBefore() {
  await createSignedInRecord(secrets, instance).save("first", "session-first");
  await createVault(secrets, `identity:${instance}:first`, () => "id").write({ id: "app-first" });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.loaded = false;
  f.user = null;
  f.secrets.clear();
  f.loads = 0;
  f.instance = null;
  f.status = "error";
  f.reachable = false;
  f.insets = [];
  f.fades = [];
  f.segments = ["(tabs)", "(today)"];
  f.editing = false;
  f.toast = vi.fn();
  f.banners = [];
  f.fading = null;
  f.holdFade = false;
  f.saved = [];
  f.save = async () => { f.saved.push(`saved before load ${f.loads + 1}`); };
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

it("opens the signed-in app offline, under the banner, once sign-in hasn't loaded in time", async () => {
  await signedInHereBefore();
  await open();
  expect(titled("Håfa Baby")).toBeDefined();
  expect(texts()).not.toContain("BabyProvider");
  await wait(offlineWaitMs);
  expect(texts()).toContain("BabyProvider");
  expect(texts()).toContain(offlineBanner);
  expect(view!.root.findAll((node) => String(node.type) === "StackScreen").map((node) => node.props.name)).not.toContain("sign-in");
});

it("sweeps the voice recordings at launch and again each time the app is really in front, never in the background", async () => {
  const { sweepDictation } = await import("./dictation-fs");
  vi.mocked(sweepDictation).mockClear();
  await open();
  expect(sweepDictation).toHaveBeenCalledTimes(1);
  await act(async () => { f.appState("background"); f.appState("inactive"); });
  expect(sweepDictation).toHaveBeenCalledTimes(1);
  await act(async () => { f.appState("active"); });
  expect(sweepDictation).toHaveBeenCalledTimes(2);
});

it("holds the app in one gesture root, so a drag that starts (the album's slide to select) keeps it from the page on Android", async () => {
  await signedInHereBefore();
  await open();
  const roots = view!.root.findAll((node) => String(node.type) === "GestureHandlerRootView");
  expect(roots).toHaveLength(1);
  expect(roots[0].props.style).toEqual({ flex: 1 });
  // Outermost, around everything the app draws: every screen, sheet and modal page sits in it.
  expect((view!.toJSON() as { type: string }).type).toBe("GestureHandlerRootView");
});

it("shows the plain screen with Try again when no account was signed in on this phone", async () => {
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  expect(texts()).not.toContain("BabyProvider");
  expect(texts()).not.toContain(offlineBanner);
  // Try again loads Clerk again (a new provider), then waits again.
  expect(f.loads).toBe(1);
  await act(async () => view!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Try again")[0].props.onPress());
  expect(f.loads).toBe(2);
  expect(titled("Håfa Baby")).toBeDefined();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
});

it("drops the banner and keeps the same app open when sign-in comes back for the same account", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  const provider = view!.root.findAll((node) => String(node.type) === "BabyProvider")[0];
  f.loaded = true;
  f.user = "first";
  await act(async () => view!.update(<Root />));
  expect(texts()).not.toContain(offlineBanner);
  // Faded, then its room given back.
  expect(f.fades).toEqual([0]);
  // The same instance: nothing she had open was closed and reopened.
  expect(view!.root.findAll((node) => String(node.type) === "BabyProvider")[0]).toBe(provider);
});

it("goes to sign-in, and forgets the saved account, when sign-in comes back with nobody signed in", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  f.loaded = true;
  await act(async () => view!.update(<Root />));
  expect(texts()).not.toContain("BabyProvider");
  expect(view!.root.findAll((node) => String(node.type) === "StackScreen").map((node) => node.props.name)).toContain("sign-in");
  expect(await createSignedInRecord(secrets, instance).read()).toBeNull();
});

const banner = () => view!.root.findAll((node) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Checks sign-in again")[0];

it("keeps the pages' own safe area under the banner, so full-screen sheets clear the notch", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  expect(texts()).toContain(offlineBanner);
  expect(f.insets.at(-1)).toBe(47);
  const live = view!.root.findAll((node) => String(node.type) === "AnimatedView")[0];
  expect(live.props.accessibilityLiveRegion).toBe("polite");
  expect(banner().props.style).toMatchObject({ paddingLeft: 28, paddingRight: 30, paddingTop: 53 });
  expect(view!.root.findAll((node) => String(node.type) === "Copy" && node.props.children === offlineBanner)[0].props.limit).toBe(1.5);
});

it("leaves a network that came back while away to her return to the app, rather than reloading sign-in in the background", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  expect(f.loads).toBe(1);
  f.reachable = true;
  const app = AppState as { currentState: string };
  app.currentState = "background";
  try {
    await act(async () => { f.network({ isConnected: false }); f.network({ isConnected: true }); await vi.advanceTimersByTimeAsync(1); });
    expect(f.loads).toBe(1);
  } finally { app.currentState = "active"; }
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("reloads Clerk from offline once sign-in answers, and reopens offline at once while it loads", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  expect(f.loads).toBe(1);
  // Still unreachable: back to the app, then a tap on the banner. Nothing reloads, nothing closes.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(texts()).toContain("BabyProvider");
  // Reachable again when the phone's network comes back.
  f.reachable = true;
  await act(async () => { f.network({ isConnected: false }); f.network({ isConnected: true }); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  await wait(1);
  expect(texts()).toContain("BabyProvider");
  expect(texts()).toContain(offlineBanner);
  // Clerk loads for her: the banner goes.
  f.loaded = true;
  f.user = "first";
  await act(async () => view!.update(<Root />));
  expect(texts()).not.toContain(offlineBanner);
});

it("leaves Clerk's first load alone while it's still trying", async () => {
  await signedInHereBefore();
  f.status = "loading";
  f.reachable = true;
  await open();
  await wait(offlineWaitMs);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
});

it("paces reloads it starts by itself across reloads, and still reloads on a tap", async () => {
  await signedInHereBefore();
  f.reachable = true;
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  // The new provider fails too, and the app is offline again. Back to the app at once: paced, no reload.
  await wait(1);
  expect(texts()).toContain(offlineBanner);
  await act(async () => { f.appState("active"); f.network({ isConnected: false }); f.network({ isConnected: true }); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  // A tap still checks, and reloads.
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(3);
  await wait(1);
  // Now a minute (twice the first pause) has to pass before it tries by itself again.
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(3);
  await wait(60_000);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(4);
});

it("doesn't reload when Clerk loaded while sign-in was being checked", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  f.loaded = true;
  f.user = "first";
  await act(async () => view!.update(<Root />));
  await act(async () => { answer(Response.json({ object: "environment" })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(texts()).toContain("BabyProvider");
});

it("never fades a banner that wasn't there", async () => {
  f.loaded = true;
  f.user = "first";
  await open();
  expect(f.fades).toEqual([]);
});

it("waits to reload by itself until she's back on a tab's own page", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.segments = ["log", "[tracker]"];
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  // Ask's chat counts as being in the middle of something too.
  f.segments = ["(tabs)", "ask"];
  await act(async () => { view!.update(<Root />); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  f.segments = ["(tabs)", "tracker"];
  await act(async () => { view!.update(<Root />); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("waits to reload by itself while an editor is open, and saves the editor first when she taps", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.editing = true;
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(f.saved).toEqual([]);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.saved).toEqual(["saved before load 2"]);
  expect(f.loads).toBe(2);
});

it("doesn't reload, keeps the editor open and says so, when what she's writing couldn't be saved", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.editing = true;
  f.save = async () => { throw Error("disk full"); };
  await open();
  await wait(offlineWaitMs);
  await act(async () => { banner().props.onPress(); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(f.toast).toHaveBeenCalledWith(expect.stringContaining("couldn’t be saved"));
  expect(texts()).toContain(offlineBanner);
});

it("puts off a reload it started by itself when she opens something while sign-in was being checked", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  // A log sheet opens while the check is out.
  f.segments = ["log", "[tracker]"];
  await act(async () => view!.update(<Root />));
  await act(async () => { answer(Response.json({ object: "environment" })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  // Back on Today, it goes.
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ object: "environment" })));
  f.segments = ["(tabs)", "(today)"];
  await act(async () => { view!.update(<Root />); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("puts off a reload it started by itself when an editor opens while sign-in was being checked", async () => {
  await signedInHereBefore();
  await open();
  await wait(offlineWaitMs);
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  f.editing = true;
  await act(async () => view!.update(<Root />));
  await act(async () => { answer(Response.json({ object: "environment" })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(f.saved).toEqual([]);
});

it("goes ahead with a reload it put off once the last editor closes", async () => {
  await signedInHereBefore();
  f.reachable = true;
  f.editing = true;
  await open();
  await wait(offlineWaitMs);
  await act(async () => { f.appState("active"); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  f.editing = false;
  await act(async () => { view!.update(<Root />); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
});

it("keeps the pages' top inset with the banner until it has faded, not just until offline ends", async () => {
  await signedInHereBefore();
  f.holdFade = true;
  await open();
  await wait(offlineWaitMs);
  expect(f.banners.at(-1)).toBe(true);
  f.loaded = true;
  f.user = "first";
  await act(async () => view!.update(<Root />));
  // Fading: still the banner's.
  expect(f.banners.at(-1)).toBe(true);
  await act(async () => f.fading!({ finished: true }));
  expect(f.banners.at(-1)).toBe(false);
});
