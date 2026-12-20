import { describe, expect, it } from "vitest";
import { pickerBounds } from "./date-bounds";

describe("date picker bounds", () => {
  it("lets a date-only field reach noon on its last day, and drops a lower bound past the upper one", () => {
    const today = new Date(2026, 11, 20), noon = new Date(2026, 11, 20, 12);
    expect(pickerBounds(true, undefined, today).upper!.getTime()).toBeGreaterThanOrEqual(noon.getTime());
    expect(pickerBounds(true, undefined, today).upper!.getDate()).toBe(20);
    expect(pickerBounds(false, undefined, today).upper).toBe(today);
    const later = new Date(2027, 0, 5);
    expect(pickerBounds(true, later, today).lower).toBeUndefined();
    const birth = new Date(2019, 5, 1);
    expect(pickerBounds(true, birth, today).lower).toBe(birth);
  });
});
