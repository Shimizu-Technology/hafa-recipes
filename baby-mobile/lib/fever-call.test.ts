import { describe, expect, it } from "vitest";
import { feverCall } from "./fever-call";

// Day 84, when the baby is 12 weeks old and the line stops, is December 2 for a September 9 birth.
const birth = "2026-09-09", guam = "Pacific/Guam", on = (iso: string) => new Date(iso);

describe("the fever line for a baby under 12 weeks", () => {
  it("starts at AAP's 100.4°F, in °F", () => {
    expect(feverCall({ value: 100.3, unit: "f" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 100.4, unit: "f" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(true);
    expect(feverCall({ value: 102, unit: "f" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(true);
  });
  it("starts at 38.0°C, in °C", () => {
    expect(feverCall({ value: 37.9, unit: "c" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 38, unit: "c" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(true);
    expect(feverCall({ value: 38.5, unit: "c" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(true);
  });
  it("compares each reading in the scale it was logged in, and needs a scale", () => {
    expect(feverCall({ value: 99, unit: "c" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(true);
    expect(feverCall({ value: 38.5, unit: "f" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 101 }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: "101", unit: "f" }, birth, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
  });
  it("applies from the birth date through day 83, on the family's clock at the time of the reading", () => {
    expect(feverCall({ value: 100.4, unit: "f" }, birth, on("2026-09-08T14:00:00Z"), guam)).toBe(true);
    // 23:00 on December 1 in Guam is day 83; midnight starts day 84.
    expect(feverCall({ value: 100.4, unit: "f" }, birth, on("2026-12-01T13:00:00Z"), guam)).toBe(true);
    expect(feverCall({ value: 100.4, unit: "f" }, birth, on("2026-12-01T14:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 104, unit: "f" }, birth, on("2027-01-15T00:00:00Z"), guam)).toBe(false);
  });
  it("says nothing without a birth date, or for a reading dated before it", () => {
    expect(feverCall({ value: 101, unit: "f" }, null, on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 101, unit: "f" }, "", on("2026-11-01T00:00:00Z"), guam)).toBe(false);
    expect(feverCall({ value: 101, unit: "f" }, birth, on("2026-09-08T13:00:00Z"), guam)).toBe(false);
  });
  it("says nothing for a time that can't be read, rather than failing", () => {
    expect(feverCall({ value: 101, unit: "f" }, birth, on("not a time"), guam)).toBe(false);
  });
});
