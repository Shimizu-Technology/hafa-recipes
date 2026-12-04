import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// #841: a share recovers into the account that made it. Only an accountless
// share asks, and another account's share is never imported here.
const state = vi.hoisted(() => ({
  owner: "owner-a", generation: 3, captures: [] as unknown[], alert: vi.fn(), load: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Alert: { alert: state.alert },
  AppState: { addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("expo-share-intent", () => ({ useShareIntentContext: () => ({ shareIntent: {}, hasShareIntent: false, resetShareIntent() {} }) }));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("@/lib/capture", () => ({ archiveCapturedImport: vi.fn(), updateImportReferences: vi.fn(),
  sharedWorkoutURL: (url: string | null) => url ?? undefined }));
vi.mock("@/lib/capture-io", () => ({ normalizeImages: vi.fn(), normalizeDocument: vi.fn(), cleanupCaptureFiles: vi.fn() }));
vi.mock("@/lib/class-import", () => ({ isClassPage: () => false, classText: (text: string) => text, classDate: vi.fn() }));
vi.mock("@/lib/training", () => ({ trainingTimezone: vi.fn() }));
vi.mock("@/lib/private-form", () => ({ createPrivateDraftSlot: () => ({ load: state.load }) }));
vi.mock("@/components/native-share-session", () => ({ useNativeShareSession: () => undefined }));
vi.mock("../components/native-share-session", () => ({ useNativeShareSession: () => undefined }));
vi.mock("@/modules/hafa-workouts-share/src", () => ({ nativeSharingAvailable: true,
  captures: async () => state.captures, acknowledge: vi.fn(async () => true) }));
vi.mock("@/lib/context", () => ({ useTraining: () => ({ api: {}, owner: state.owner, storage: { isCurrent: () => true },
  localDrafts: {}, isCurrentAccount: () => true, enrollment: { enrolled: true, generation: state.generation } }) }));
import { ShareCapture } from "../components/share-capture";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const capture = (account: { ownerId?: string; generation?: number }) => ({
  captureKey: "hafaworkoutsShareKey.one", captureId: "capture-one", isPublic: false,
  url: "https://about.wodup.com/", text: "", files: [], ...account,
});
const prompted = () => state.alert.mock.calls.some(([title]) => title === "Import your saved source?");
async function recover() {
  await act(async () => { tree = create(createElement(ShareCapture)); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
beforeEach(() => {
  vi.clearAllMocks(); state.owner = "owner-a"; state.generation = 3;
  // Intake stops at the draft slot; reaching it means the share was taken for this account.
  state.load.mockReturnValue(new Promise(() => undefined));
});
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

it("recovers a share made while signed in straight into that account, without the no-account prompt", async () => {
  state.captures = [capture({ ownerId: "owner-a", generation: 3 })];
  await recover();
  expect(prompted()).toBe(false);
  expect(state.load).toHaveBeenCalled();
});
it("still asks before importing a share made while signed out", async () => {
  state.captures = [capture({})];
  await recover();
  expect(prompted()).toBe(true);
  expect(state.load).not.toHaveBeenCalled();
  const later = state.alert.mock.calls.find(([title]) => title === "Import your saved source?")![2][0];
  await act(async () => { later.onPress(); });
  expect(state.load).not.toHaveBeenCalled();
});
it("never imports another account's share into the account opened now", async () => {
  state.captures = [capture({ ownerId: "owner-a", generation: 3 })];
  state.owner = "owner-b"; state.generation = 7;
  await recover();
  expect(prompted()).toBe(false);
  expect(state.load).not.toHaveBeenCalled();
});
it("never imports a share from an earlier membership of the same account", async () => {
  state.captures = [capture({ ownerId: "owner-a", generation: 2 })];
  await recover();
  expect(prompted()).toBe(false);
  expect(state.load).not.toHaveBeenCalled();
});
