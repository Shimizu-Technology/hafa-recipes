import { expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: scope.alert }, Platform: { OS: "ios" } }));

import { anotherDose } from "../components/another-dose";

const now = new Date("2026-12-20T18:00:00Z"), guam = "Pacific/Guam",
  asked = (at: string) => { void anotherDose([{ name: "Vitamin D", last: { occurred_at: at } }], guam, now); return scope.alert.mock.calls.at(-1)![0]; };

it("says how long ago a dose was, and its clock time when 'ago' would read as a safe gap", () => {
  expect(asked("2026-12-20T17:50:00Z")).toBe("Logged 10\u00A0min ago.");
  expect(asked("2026-12-20T18:00:30Z")).toBe("Logged just now.");
  // Both logged late or ahead, so close to each other but not to now.
  expect(asked("2026-12-20T15:05:00Z")).toBe("Logged for 1:05 AM.");
  expect(asked("2026-12-20T18:20:00Z")).toBe("Logged for 4:20 AM.");
});
