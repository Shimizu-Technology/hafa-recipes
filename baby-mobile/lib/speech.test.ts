import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said = vi.hoisted(() => ({ finished: [] as ((event: { announcement?: string }) => void)[] }));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    announceForAccessibility: vi.fn(),
    addEventListener: (_: string, listener: (event: { announcement?: string }) => void) => { said.finished.push(listener); return { remove: () => undefined }; },
  },
}));
import { afterSpeech, announce } from "./speech";

beforeEach(() => { vi.useFakeTimers(); said.finished.length = 0; });
afterEach(() => { vi.useRealTimers(); });

it("k: waits for an announcement that starts while it waits, not only the one before it", async () => {
  let moved = false;
  void afterSpeech().then(() => { moved = true; });
  // Ask's "Added to your question", said right after it asked to move focus.
  announce("Added to your question. Edit it, then send.");
  await vi.advanceTimersByTimeAsync(400);
  expect(moved).toBe(false);
  said.finished.forEach((listener) => listener({ announcement: "Added to your question. Edit it, then send." }));
  await vi.advanceTimersByTimeAsync(0);
  expect(moved).toBe(true);
});
