import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The root screen when sign-in (Clerk) never loads (Dec 10): no endless spinner.
const f = vi.hoisted(() => ({ loaded: false, user: null as string | null, secrets: new Map<string, string>() }));
vi.mock("@clerk/expo", () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () => f.loaded
    ? { isLoaded: true, isSignedIn: !!f.user, userId: f.user, sessionId: f.user && `session-${f.user}`, getToken: async () => f.user }
    : { isLoaded: false, getToken: async () => null },
}));
vi.mock("expo-router", () => {
  const Stack = ({ children }: { children: React.ReactNode }) => React.createElement("Stack", null, children);
  Stack.Screen = "StackScreen";
  Stack.Protected = ({ guard, children }: { guard: boolean; children: React.ReactNode }) => (guard ? children : null);
  return { Stack, ThemeProvider: ({ children }: { children: React.ReactNode }) => children, DarkTheme: { colors: {} }, DefaultTheme: { colors: {} } };
});
vi.mock("react-native-safe-area-context", async () => {
  const insets = { top: 47, bottom: 34, left: 0, right: 0 };
  const SafeAreaInsetsContext = React.createContext(insets);
  return { SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children, SafeAreaInsetsContext,
    useSafeAreaInsets: () => React.useContext(SafeAreaInsetsContext) };
});
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, View: "View", useColorScheme: () => "light" }));
vi.mock("expo-status-bar", () => ({ StatusBar: "StatusBar" }));
vi.mock("expo-font", () => ({ useFonts: () => [true, null] }));
vi.mock("expo-splash-screen", () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
vi.mock("expo-share-intent", () => ({ ShareIntentProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/lib/config", () => ({
  configuration: { clerkKey: "pk_test_instance", clerkEnvironment: "development", environment: "development" },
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
vi.mock("@/components/space-boundary", () => ({ SpaceBoundary: ({ children }: { children: React.ReactNode }) => children }));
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
vi.mock("@/components/ui", () => ({
  Button: "Button", Copy: "Copy", Loading: "Loading", Notice: "Notice", Screen: "Screen",
  ToastProvider: ({ children }: { children: React.ReactNode }) => children, NativeHeaderContext: React.createContext(false),
  fonts: {}, palettes: { light: { background: "", text: "", tabBarBorder: "", action: "" }, dark: {} },
  useColors: () => ({ background: "sand", tile: "tile", border: "border", text: "ink", action: "ink" }),
}));

import Root from "../app/_layout";
import { createSignedInRecord, offlineBanner, offlineWaitMs } from "./offline-account";
import { createVault, type SecretStorage } from "./vault";

const instance = "development:pk_test_instance";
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

it("shows the plain screen with Try again when no account was signed in on this phone", async () => {
  await open();
  await wait(offlineWaitMs);
  expect(titled("Can’t reach sign-in right now")).toBeDefined();
  expect(texts()).not.toContain("BabyProvider");
  expect(texts()).not.toContain(offlineBanner);
  // Try again looks afresh, after another wait.
  await act(async () => view!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Try again")[0].props.onPress());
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
