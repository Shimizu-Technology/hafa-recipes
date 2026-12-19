import { expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { choiceWindow, customDraft } from "./stats-choice";

// Noon on Dec 10 in Guam (UTC+10).
const now = new Date("2026-12-10T02:00:00Z"), zone = "Pacific/Guam", at = (iso: string) => Date.parse(iso);

it("works out the window the API reads for each Stats range", () => {
  expect(choiceWindow({ range: "24h" }, now, zone)).toEqual({ from: at("2026-12-09T02:00:00Z"), to: now.getTime(), statsFrom: at("2026-12-09T02:00:00Z") });
  expect(choiceWindow({ range: "7d" }, now, zone)).toEqual({ from: at("2026-12-02T14:00:00Z"), to: now.getTime(), statsFrom: at("2026-12-02T14:00:00Z") });
  expect(choiceWindow({ range: "30d" }, now, zone)?.from).toBe(at("2026-11-09T14:00:00Z"));
});

it("ends custom dates at the last day's midnight, or now when they run through today", () => {
  expect(choiceWindow({ range: "custom", from: "2026-12-01", to: "2026-12-03" }, now, zone))
    .toEqual({ from: at("2026-11-30T14:00:00Z"), to: at("2026-12-03T14:00:00Z"), statsFrom: at("2026-11-30T14:00:00Z") });
  expect(choiceWindow({ range: "custom", from: "2026-12-08", to: "2026-12-10" }, now, zone)?.to).toBe(now.getTime());
  expect(choiceWindow({ range: "custom", from: "2026-12-05", to: "2026-12-01" }, now, zone)).toBeNull();
  expect(choiceWindow({ range: "custom", from: "2026-12-11", to: "2026-12-12" }, now, zone)).toBeNull();
});

it("has nothing at the stroke of midnight for today only", () => {
  expect(choiceWindow({ range: "custom", from: "2026-12-10", to: "2026-12-10" }, new Date("2026-12-09T14:00:00Z"), zone)).toBeNull();
});

it("starts custom dates at the last two weeks until she picks her own", () => {
  expect(customDraft(null, "2026-12-10")).toEqual({ from: "2026-11-27", to: "2026-12-10" });
  expect(customDraft({ from: "2026-12-01", to: "2026-12-02" }, "2026-12-10")).toEqual({ from: "2026-12-01", to: "2026-12-02" });
});
