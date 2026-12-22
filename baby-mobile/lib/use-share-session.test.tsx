import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ appState: "active", signedIn: true, baby: null as any, foreground: null as null | ((state: string) => void), previous: null as string | null,
  suspendSession: vi.fn(async () => undefined), clearSession: vi.fn(async () => undefined), configureSession: vi.fn(async () => undefined), noteSignedIn: vi.fn(async () => undefined),
  publishCategories: vi.fn(async () => undefined) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { get currentState() { return mock.appState; }, addEventListener: (_: string, fn: (state: string) => void) => { mock.foreground = fn; return { remove() {} }; } } }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: mock.signedIn }) }));
vi.mock("./context", () => ({ useBaby: () => mock.baby }));
vi.mock("./config", () => ({ configuration: { apiBase: "https://api.test" } }));
vi.mock("@/modules/hafa-baby-share/src", () => ({ nativeSharingAvailable: true, sessionOwner: async () => mock.previous, clearSession: mock.clearSession, suspendSession: mock.suspendSession,
  installationId: async () => "install", configureSession: mock.configureSession, noteSignedIn: mock.noteSignedIn, publishCategories: mock.publishCategories }));
vi.mock("./share-session-state", async (original) => ({ ...(await original<object>()) }));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearSession: mock.clearSession, suspendSession: mock.suspendSession }));
import { askForShareSession, onSharesChanged } from "./share-session-state";
import { ShareSessionGuard, useShareSession } from "./use-share-session";

const personal = "22222222-2222-4222-8222-222222222222", family = "11111111-1111-4111-8111-111111111111";
const own = { id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, shared = { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 };
const expires_at = "2027-01-01T00:00:00Z";
function account(bootstrap: object, session: object = {}) {
  const request = vi.fn(async (..._: unknown[]) => ({ credential_id: "c", token: "hfbs_v1.c.s", generation: 1, expires_at, ...session }));
  return { owner: "owner", current: () => true, state: { bootstrap: { generation: 1, profile: {}, active: true, ...bootstrap } }, api: { request } };
}
function Probe() { useShareSession(); return null; }
let renderer: ReactTestRenderer | undefined;
const mount = async (baby: any) => {
  mock.baby = baby;
  await act(async () => { renderer = create(<Probe />); });
};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.previous = null; mock.signedIn = true; mock.appState = "active"; });
afterEach(async () => { await act(async () => renderer?.unmount()); vi.unstubAllGlobals(); });

describe("the share sheet's sign-in note", () => {
  it("is written once Clerk knows, before any of the app's own setup", async () => {
    await act(async () => { renderer = create(<ShareSessionGuard />); });
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(1);
  });
  it("is written again on coming back and on the way to another app, since clearing a space takes it while still signed in", async () => {
    await act(async () => { renderer = create(<ShareSessionGuard />); });
    await act(async () => { mock.foreground?.("active"); });
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(2);
    await act(async () => { mock.foreground?.("inactive"); });
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(3);
  });
  it("waits for her to open the app after a cold launch in the background", async () => {
    mock.appState = "background";
    await act(async () => { renderer = create(<ShareSessionGuard />); });
    expect(mock.noteSignedIn).not.toHaveBeenCalled();
    mock.appState = "active";
    await act(async () => { mock.foreground?.("active"); });
    expect(mock.noteSignedIn).toHaveBeenCalledOnce();
  });
  it("retires a signed-out session only once she opens the app, not on a background launch", async () => {
    mock.signedIn = false;
    mock.appState = "background";
    await act(async () => { renderer = create(<ShareSessionGuard />); });
    expect(mock.suspendSession).not.toHaveBeenCalled();
    mock.appState = "active";
    await act(async () => { mock.foreground?.("active"); });
    expect(mock.suspendSession).toHaveBeenCalledOnce();
  });
  it("asks for no credential on a background launch, and does on opening the app", async () => {
    mock.appState = "background";
    const baby: any = account({});
    baby.api.records = vi.fn(async () => ({ items: [] }));
    await mount(baby);
    expect(baby.api.request).not.toHaveBeenCalled();
    expect(mock.noteSignedIn).not.toHaveBeenCalled();
    mock.appState = "active";
    await act(async () => { mock.foreground?.("active"); });
    expect(baby.api.request).toHaveBeenCalledOnce();
  });
  it("is never written in the background, where its file lock could outlast the app's suspension (0xdead10cc)", async () => {
    await act(async () => { renderer = create(<ShareSessionGuard />); });
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(1);
    await act(async () => { mock.foreground?.("background"); });
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(1);
  });
});
describe("the share sheet's categories", () => {
  const category = (id: string, space_id: string, updated_at: string) => ({ id, kind: "collection", title: id, space_id, updated_at });
  it("are the session's own space's, sent for the credential just configured", async () => {
    const baby: any = account({ personal_space_id: personal, spaces: [own, shared] }, { space_id: family });
    baby.api.records = vi.fn(async () => ({ items: [category("mine", personal, "2026-11-03T00:00:00Z"),
      category("ours", family, "2026-11-02T00:00:00Z")] }));
    await mount(baby);
    expect(baby.api.records).toHaveBeenCalledWith({ kind: "collection", limit: 100 });
    expect(mock.publishCategories).toHaveBeenCalledWith([{ id: "ours", title: "ours" }], "owner", 1, family);
    expect(mock.configureSession.mock.invocationCallOrder[0]).toBeLessThan(mock.publishCategories.mock.invocationCallOrder[0]);
  });
  it("offers waiting shares while the optional categories request is still pending", async () => {
    const baby: any = account({});
    let answer!: (page: { items: unknown[] }) => void;
    baby.api.records = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const changed = vi.fn();
    const stop = onSharesChanged(changed);
    try {
      await mount(baby);
      expect(mock.configureSession).toHaveBeenCalledOnce();
      expect(changed).toHaveBeenCalledOnce();
      expect(mock.publishCategories).not.toHaveBeenCalled();
      await act(async () => { answer({ items: [] }); });
      expect(mock.publishCategories).toHaveBeenCalledOnce();
      expect(changed).toHaveBeenCalledOnce();
    } finally { stop(); }
  });
  it("leave the last list alone when they can't be had, and never hold up the credential", async () => {
    const baby: any = account({});
    baby.api.records = vi.fn(async () => { throw Error("offline"); });
    await mount(baby);
    expect(mock.configureSession).toHaveBeenCalledTimes(1);
    expect(mock.publishCategories).not.toHaveBeenCalled();
  });
});
describe("the share credential", () => {
  it("tells the sheet it's signed in even when the credential can't be had yet", async () => {
    const baby = account({});
    baby.api.request.mockRejectedValue(Error("offline"));
    await mount(baby);
    expect(mock.noteSignedIn).toHaveBeenCalledTimes(1);
    expect(mock.configureSession).not.toHaveBeenCalled();
  });
  it("still asks for the credential if that note can't be written", async () => {
    mock.noteSignedIn.mockRejectedValueOnce(Error("locked"));
    const baby = account({});
    await mount(baby);
    expect(baby.api.request).toHaveBeenCalledTimes(1);
  });
  it("with the flag off asks as it did, and names no destination", async () => {
    mock.previous = "owner:1";
    const baby = account({});
    await mount(baby);
    expect(mock.clearSession).not.toHaveBeenCalled();
    expect(baby.api.request).toHaveBeenCalledWith("/share/session", "POST", { installation_id: "install" }, 1);
    expect(mock.configureSession.mock.calls[0].slice(2)).toEqual(["owner", null]);
  });
  it("updating from a build before spaces rebinds, with its pending captures still there", async () => {
    mock.previous = "owner:1";
    const baby = account({ personal_space_id: personal, spaces: [own] }, { space_id: personal });
    await mount(baby);
    expect(mock.clearSession).not.toHaveBeenCalled();
    expect(baby.api.request.mock.calls[0][3]).toEqual({ generation: 1, space_id: personal });
    expect(mock.configureSession.mock.calls[0].slice(2)).toEqual(["owner", "personal"]);
  });
  it("after Create family rebinds to the family, without clearing a thing", async () => {
    mock.previous = "owner:1:personal";
    const baby = account({ personal_space_id: personal, spaces: [own, shared] }, { space_id: family });
    await mount(baby);
    expect(mock.clearSession).not.toHaveBeenCalled();
    expect(baby.api.request.mock.calls[0][3]).toEqual({ generation: 1, space_id: family });
    expect(mock.configureSession.mock.calls[0].slice(2)).toEqual(["owner", family]);
  });
  it("gets a new credential when the family changes, which is what a 401 on a capture asks for", async () => {
    const baby = account({ personal_space_id: personal, spaces: [own] }, { space_id: personal });
    await mount(baby);
    expect(baby.api.request).toHaveBeenCalledTimes(1);
    mock.baby = { ...baby, state: { bootstrap: { ...baby.state.bootstrap, spaces: [own, shared] } } };
    await act(async () => { renderer!.update(<Probe />); });
    expect(baby.api.request).toHaveBeenCalledTimes(2);
    expect(mock.clearSession).not.toHaveBeenCalled();
  });
  it("asks again as soon as the flag turns on, which is what tells the gate this phone has updated", async () => {
    const baby = account({});
    await mount(baby);
    expect(baby.api.request).toHaveBeenCalledTimes(1);
    mock.baby = { ...baby, state: { bootstrap: { ...baby.state.bootstrap, personal_space_id: personal, spaces: [own] } } };
    await act(async () => { renderer!.update(<Probe />); });
    expect(baby.api.request).toHaveBeenCalledTimes(2);
    expect(baby.api.request.mock.calls[1][3]).toEqual({ generation: 1, space_id: personal });
  });
  it("asks again when the Family screen wants a fresh answer about this phone", async () => {
    const baby = account({ personal_space_id: personal, spaces: [own] }, { space_id: personal });
    await mount(baby);
    expect(baby.api.request).toHaveBeenCalledTimes(1);
    await act(async () => { askForShareSession(); });
    expect(baby.api.request).toHaveBeenCalledTimes(2);
  });
  it("settles once this phone has answered, so the check that follows includes it", async () => {
    const baby = account({ personal_space_id: personal, spaces: [own] }, { space_id: personal });
    await mount(baby);
    const response = baby.api.request.getMockImplementation()!;
    let answer = () => {};
    baby.api.request.mockImplementationOnce(async (...args) => { await new Promise<void>((done) => { answer = done; }); return response(...args); });
    let settled = false;
    await act(async () => { void askForShareSession()!.then(() => { settled = true; }); });
    expect(settled).toBe(false);
    await act(async () => { answer(); });
    expect(settled).toBe(true);
  });
  it("gets a new one each time the app comes forward, so a capture refused with a 401 meanwhile is back in play", async () => {
    const baby = account({ personal_space_id: personal, spaces: [own] }, { space_id: personal });
    await mount(baby);
    await act(async () => { mock.foreground?.("active"); });
    expect(baby.api.request).toHaveBeenCalledTimes(2);
    expect(mock.clearSession).not.toHaveBeenCalled();
  });
  it("after leaving or removal from the family, retires the old credential before asking, so a failed request leaves no family names", async () => {
    mock.previous = `owner:1:${family}`;
    const baby = account({ personal_space_id: personal, spaces: [own] });
    baby.api.request.mockRejectedValue(Error("offline"));
    await mount(baby);
    expect(mock.suspendSession).toHaveBeenCalledTimes(1);
    expect(mock.suspendSession.mock.invocationCallOrder[0]).toBeLessThan(baby.api.request.mock.invocationCallOrder[0]);
    // Suspending keeps the captures it made; only another account's credential is privacy-cleared.
    expect(mock.clearSession).not.toHaveBeenCalled();
    expect(mock.configureSession).not.toHaveBeenCalled();
  });
  it("keeps a credential for a family it's still a parent in, and its own space's, without retiring either", async () => {
    for (const previous of [`owner:1:${family}`, "owner:1:personal", "owner:1"]) {
      vi.clearAllMocks();
      mock.previous = previous;
      await mount(account({ personal_space_id: personal, spaces: [own, shared] }, { space_id: family }));
      expect(mock.suspendSession).not.toHaveBeenCalled();
      await act(async () => renderer?.unmount());
    }
  });
  it("retires a credential from before its own space was cleared, before asking", async () => {
    mock.previous = "owner:1:personal";
    const baby = account({ generation: 2, personal_space_id: personal, spaces: [{ ...own, generation: 2 }] }, { space_id: personal, generation: 2 });
    await mount(baby);
    expect(mock.suspendSession.mock.invocationCallOrder[0]).toBeLessThan(baby.api.request.mock.invocationCallOrder[0]);
  });
  it("suspends the old credential and asks again when a family's generation changes", async () => {
    mock.previous = `owner:1:${family}`;
    const baby = account({ personal_space_id: personal, spaces: [own, shared] }, { space_id: family, generation: 1 });
    await mount(baby);
    expect(mock.suspendSession).not.toHaveBeenCalled();
    expect(baby.api.request).toHaveBeenCalledTimes(1);
    mock.baby = { ...baby, state: { bootstrap: { ...baby.state.bootstrap, spaces: [own, { ...shared, generation: 2 }] } } };
    await act(async () => { renderer!.update(<Probe />); });
    expect(mock.suspendSession).toHaveBeenCalledTimes(1);
    expect(baby.api.request).toHaveBeenCalledTimes(2);
    expect(mock.suspendSession.mock.invocationCallOrder[0]).toBeLessThan(baby.api.request.mock.invocationCallOrder[1]);
  });
  it("#989: Just me retires the family credential before asking for her own, so a failed request can't leave shares going to the family", async () => {
    mock.previous = `owner:1:${family}`;
    const baby = account({ personal_space_id: personal, spaces: [own, shared], profile: { new_entries_shared: false } }, { space_id: personal });
    baby.api.request.mockRejectedValue(Error("offline"));
    await mount(baby);
    expect(mock.suspendSession).toHaveBeenCalledTimes(1);
    expect(mock.suspendSession.mock.invocationCallOrder[0]).toBeLessThan(baby.api.request.mock.invocationCallOrder[0]);
    expect(baby.api.request.mock.calls[0][3]).toEqual({ generation: 1, space_id: personal });
    expect(mock.clearSession).not.toHaveBeenCalled();
  });
  it("#989: choosing Just me while open asks again, retiring the family credential first; her own space's stays", async () => {
    mock.previous = `owner:1:${family}`;
    const baby = account({ personal_space_id: personal, spaces: [own, shared] }, { space_id: family });
    await mount(baby);
    expect(mock.suspendSession).not.toHaveBeenCalled();
    mock.baby = { ...baby, state: { bootstrap: { ...baby.state.bootstrap, profile: { new_entries_shared: false } } } };
    await act(async () => { renderer!.update(<Probe />); });
    expect(mock.suspendSession).toHaveBeenCalledTimes(1);
    expect(baby.api.request.mock.calls[1][3]).toEqual({ generation: 1, space_id: personal });
    expect(mock.suspendSession.mock.invocationCallOrder[0]).toBeLessThan(baby.api.request.mock.invocationCallOrder[1]);
    await act(async () => renderer?.unmount());
    vi.clearAllMocks();
    mock.previous = "owner:1:personal";
    await mount(account({ personal_space_id: personal, spaces: [own, shared], profile: { new_entries_shared: false } }, { space_id: personal }));
    expect(mock.suspendSession).not.toHaveBeenCalled();
  });
  it("still clears another account's", async () => {
    mock.previous = "someone-else:1";
    await mount(account({}));
    expect(mock.clearSession).toHaveBeenCalledTimes(1);
  });
});

it("a signed-out lapse suspends authority without privacy-clearing originals, including retry after unlock", async () => {
  mock.signedIn = false;
  mock.suspendSession.mockRejectedValueOnce(Error("protected data locked"));
  await act(async () => { renderer = create(<ShareSessionGuard />); });
  expect(mock.suspendSession).toHaveBeenCalledOnce();
  expect(mock.clearSession).not.toHaveBeenCalled();
  await act(async () => { mock.foreground?.("active"); });
  expect(mock.suspendSession).toHaveBeenCalledTimes(2);
});
