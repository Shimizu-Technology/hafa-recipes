import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ calls: [] as string[], clear: vi.fn(), discard: vi.fn(), erase: vi.fn(),
  cleanup: undefined as undefined | ((owner: string, binding: string) => Promise<void>) }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("./private-device", () => ({ erasePrivateDeviceData: state.erase }));
vi.mock("./enrollment-bootstrap", () => ({ createVerifiedIdentityCache: () => ({ load: vi.fn() }) }));
vi.mock("./logout-recovery", () => ({ createLogoutRecovery: (options: { cleanup: typeof state.cleanup }) => { state.cleanup = options.cleanup; return {}; } }));
vi.mock("./native-share-session", () => ({ clearNativeShareSession: state.clear }));
vi.mock("@/modules/hafa-workouts-share/src", () => ({ discardCaptures: state.discard }));
import "./logout-recovery-native";
beforeEach(() => {
  vi.clearAllMocks(); state.calls = [];
  state.clear.mockImplementation(async () => { state.calls.push("teardown"); });
  state.discard.mockImplementation(async () => { state.calls.push("discard"); });
  state.erase.mockImplementation(async () => { state.calls.push("erase"); });
});
it("atomically tears down share ownership before discarding and erasing on logout", async () => {
  await state.cleanup!("owner", "binding");
  expect(state.calls).toEqual(["teardown", "discard", "erase"]);
  expect(state.clear).toHaveBeenCalledTimes(1);
  expect(state.clear).toHaveBeenCalledWith();
  expect(state.discard).toHaveBeenCalledWith("owner");
  expect(state.erase).toHaveBeenCalledWith("owner", "binding", true);
});
it("keeps cleanup pending without discarding or erasing when share teardown fails", async () => {
  state.clear.mockRejectedValueOnce(Error("journal unreadable"));
  await expect(state.cleanup!("owner", "binding")).rejects.toThrow("journal unreadable");
  expect(state.discard).not.toHaveBeenCalled();
  expect(state.erase).not.toHaveBeenCalled();
});
