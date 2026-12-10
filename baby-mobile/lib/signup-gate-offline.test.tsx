import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Production's signup gate while the app is open offline, and when sign-in comes back for the same account (Dec 10).
const f = vi.hoisted(() => ({
  loaded: false,
  pending: vi.fn<(session: string, user: string) => Promise<boolean>>(),
  recoverable: vi.fn<(user: string) => Promise<boolean>>(),
}));
const session = { id: "session-first", user: { id: "first" } };
vi.mock("@clerk/expo", () => ({
  useAuth: () => f.loaded
    ? { isLoaded: true, isSignedIn: true, userId: "first", sessionId: "session-first", getToken: async () => "token" }
    : { isLoaded: false, getToken: async () => null },
  useSession: () => (f.loaded ? { isLoaded: true, session } : { isLoaded: false, session: undefined }),
  useClerk: () => ({ session: f.loaded ? session : undefined, signOut: vi.fn() }),
}));
vi.mock("../lib/config", () => ({ configuration: { apiBase: "https://baby.test", clerkEnvironment: "production" } }));
vi.mock("../lib/signup-setup", () => ({ signupSetup: { pending: f.pending, recoverable: f.recoverable, begin: vi.fn(), complete: vi.fn(), clear: vi.fn() } }));
vi.mock("../lib/waiting-shares", () => ({ confirmSignOut: vi.fn() }));
vi.mock("../lib/share-session-state", () => ({ revokeShareSession: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../components/ui", () => ({ Button: "Button", Loading: "Loading", Notice: "Notice", Screen: "Screen" }));

import { SignupGate } from "../components/signup-gate";
import { OfflineAccount, type OfflineSession } from "./offline-account";

const offline: OfflineSession = {
  account: { instance: "production:pk_live", userId: "first", sessionId: "session-first" },
  end: async () => {}, settles: () => () => {}, flushes: () => () => {},
};
let view: ReactTestRenderer | undefined;
const tree = (open: OfflineSession | null) =>
  <OfflineAccount.Provider value={open}><SignupGate><>opened</></SignupGate></OfflineAccount.Provider>;
const opened = () => JSON.stringify(view!.toJSON()).includes("opened");
const titled = (title: string) => view!.root.findAll((node) => String(node.type) === "Screen" && node.props.title === title).length > 0;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.loaded = false;
  f.pending.mockReset();
  f.recoverable.mockReset().mockResolvedValue(false);
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

it("lets the saved account through offline, and keeps it open while the check runs again once sign-in is back", async () => {
  let answer: (pending: boolean) => void = () => {};
  f.pending.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await act(async () => { view = create(tree(offline)); });
  expect(opened()).toBe(true);
  f.loaded = true;
  await act(async () => view!.update(tree(null)));
  expect(f.pending).toHaveBeenCalledWith("session-first", "first");
  // Checking: what she has open stays.
  expect(opened()).toBe(true);
  await act(async () => answer(false));
  expect(opened()).toBe(true);
});

it("still shows what the check finds, once sign-in is back", async () => {
  f.pending.mockResolvedValue(false);
  f.recoverable.mockResolvedValue(true);
  await act(async () => { view = create(tree(offline)); });
  f.loaded = true;
  await act(async () => view!.update(tree(null)));
  expect(opened()).toBe(false);
  expect(titled("Finish account setup")).toBe(true);
});

it("holds a session that was never open offline until it's checked, as before", async () => {
  f.pending.mockImplementation(() => new Promise(() => {}));
  f.loaded = true;
  await act(async () => { view = create(tree(null)); });
  expect(opened()).toBe(false);
  expect(titled("Getting your account ready")).toBe(true);
});
