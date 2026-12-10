import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Where the app's first route and a family link land while it's open offline for the saved account (Dec 10).
const f = vi.hoisted(() => ({ loaded: true, signedIn: false }));
vi.mock("@clerk/expo", () => ({
  useAuth: () => (f.loaded ? { isLoaded: true, isSignedIn: f.signedIn, userId: f.signedIn ? "first" : null, sessionId: null, getToken: vi.fn() } : { isLoaded: false, getToken: vi.fn() }),
}));
vi.mock("expo-router", () => ({ Redirect: "Redirect", router: { push: vi.fn() } }));
vi.mock("../lib/join-link", () => ({ hasJoinLink: () => false }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Screen: "Screen", Section: "Section" }));

import Index from "../app/index";
import JoinLink from "../app/join";
import { OfflineAccount, type OfflineSession } from "./offline-account";

const offline: OfflineSession = {
  account: { instance: "production:pk_live", userId: "first", sessionId: "session-first" },
  end: async () => {}, settles: () => () => {}, flushes: () => () => {},
};
let view: ReactTestRenderer | undefined;
const redirect = () => view!.root.findAll((node) => String(node.type) === "Redirect")[0]?.props.href;
async function open(page: React.ReactElement, session: OfflineSession | null) {
  await act(async () => { view = create(<OfflineAccount.Provider value={session}>{page}</OfflineAccount.Provider>); });
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.loaded = true;
  f.signedIn = false;
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

it("opens Today for the saved account offline, not sign-in", async () => {
  f.loaded = false;
  await open(<Index />, offline);
  expect(redirect()).toBe("/(tabs)/(today)");
});
it("sends a family link to Family for the saved account offline", async () => {
  f.loaded = false;
  await open(<JoinLink />, offline);
  expect(redirect()).toBe("/family");
});
it("goes to sign-in, and shows the invitation, when Clerk says nobody is signed in", async () => {
  await open(<Index />, null);
  expect(redirect()).toBe("/sign-in");
  await act(async () => view!.unmount());
  await open(<JoinLink />, null);
  expect(redirect()).toBeUndefined();
  expect(view!.root.findAll((node) => String(node.type) === "Section")[0].props.title).toBe("You’ve been invited to a family");
});
it("follows Clerk once it has loaded, whatever was saved", async () => {
  f.signedIn = true;
  await open(<Index />, null);
  expect(redirect()).toBe("/(tabs)/(today)");
});
