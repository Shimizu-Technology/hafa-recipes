import { describe, expect, it, vi } from "vitest";
vi.mock("expo-updates", () => ({ isEmbeddedLaunch: true, updateId: "0193f6c2-aaaa-bbbb-cccc-000000000000" }));
import { runningUpdateLabel } from "./app-update";

describe("runningUpdateLabel", () => {
  it("names the bundle the build shipped with", () => {
    expect(runningUpdateLabel()).toBe("Built-in");
    expect(runningUpdateLabel({ isEmbeddedLaunch: false, updateId: null })).toBe("Built-in");
  });
  it("names a downloaded update by the start of its ID", () => {
    expect(runningUpdateLabel({ isEmbeddedLaunch: false, updateId: "0193f6c2-aaaa-bbbb-cccc-000000000000" })).toBe("Update 0193f6c2");
  });
});
