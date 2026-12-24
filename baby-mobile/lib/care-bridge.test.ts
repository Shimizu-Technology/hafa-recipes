import { afterEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ bridge: null as null | Record<string, unknown> }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native.bridge }));
const load = async (bridge: Record<string, unknown> | null) => {
  vi.resetModules();
  native.bridge = bridge;
  return (await import("../modules/hafa-baby-care/src")).feedStoppedOutsideApp;
};
afterEach(() => { native.bridge = null; });

/**
 * Done on a running feed asks this first (lib/running-feed.ts). The Dec 9 audit's "Couldn't check the Lock Screen's taps"
 * was a simulator dev client built before `feedTaps` was added: the call throws and reads as "couldn't check". Every
 * store build ships its native code with this JS (no OTA), so a phone always has it.
 */
it("can't check only when the native client predates feedTaps; a current build answers", async () => {
  expect((await load({ pendingTaps: () => [] }))("feed")).toBeNull();
  expect((await load({ feedTaps: () => [] }))("feed")).toBe(false);
  expect((await load({ feedTaps: () => [{ record_id: "feed", action: "finish", queued: true }] }))("feed")).toBe(true);
  expect((await load({ feedTaps: () => [{ record_id: "feed", action: "switch", queued: true }] }))("feed")).toBe(false);
  // No widget module at all (Android, web): nothing could have stopped it.
  expect((await load(null))("feed")).toBe(false);
});

it("reports unreadable pending taps, session status and feed changes as unknown", async () => {
  const unavailable = () => { throw Error("Unavailable"); };
  await load({ pendingTaps: unavailable, sessionState: unavailable, feedChanges: unavailable });
  const bridge = await import("../modules/hafa-baby-care/src");
  expect(bridge.pendingCareTaps("fixture-owner")).toBeNull();
  expect(bridge.careSessionState()).toBeNull();
  expect(bridge.feedChanges("fixture-owner", false)).toBeNull();
  await load(null);
  expect((await import("../modules/hafa-baby-care/src")).feedChanges("fixture-owner")).toEqual([]);
});
