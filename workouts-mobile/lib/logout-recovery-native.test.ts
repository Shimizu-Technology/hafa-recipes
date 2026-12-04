import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ calls: [] as string[], bind: vi.fn(), revoke: vi.fn(), discard: vi.fn(), erase: vi.fn(),
  cleanup: undefined as undefined | ((owner: string, binding: string) => Promise<void>) }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("./private-device", () => ({ erasePrivateDeviceData: state.erase }));
vi.mock("./enrollment-bootstrap", () => ({ createVerifiedIdentityCache: () => ({ load: vi.fn() }) }));
vi.mock("./logout-recovery", () => ({ createLogoutRecovery: (options: { cleanup: typeof state.cleanup }) => { state.cleanup = options.cleanup; return {}; } }));
vi.mock("./native-share-session", () => ({ bindNativeShareAccount: state.bind, revokeNativeSharing: state.revoke }));
vi.mock("@/modules/hafa-workouts-share/src", () => ({ discardCaptures: state.discard }));
import "./logout-recovery-native";
beforeEach(() => {
  vi.clearAllMocks(); state.calls = [];
  state.bind.mockImplementation(async () => { state.calls.push("unbind"); });
  state.revoke.mockImplementation(async () => { state.calls.push("revoke"); });
  state.discard.mockImplementation(async () => { state.calls.push("discard"); });
  state.erase.mockImplementation(async () => { state.calls.push("erase"); });
});
it("unbinds the share account before revoking and discarding on logout", async () => {
  await state.cleanup!("owner", "binding");
  expect(state.calls).toEqual(["unbind", "revoke", "discard", "erase"]);
});
it("still revokes the import capability when unbinding fails, and keeps cleanup pending", async () => {
  state.bind.mockRejectedValueOnce(Error("journal unreadable"));
  await expect(state.cleanup!("owner", "binding")).rejects.toThrow("journal unreadable");
  expect(state.revoke).toHaveBeenCalled();
});
