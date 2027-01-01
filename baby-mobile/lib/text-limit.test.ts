import { describe, expect, it } from "vitest";
import { wordsLimit } from "./text-limit";

describe("how far words grow", () => {
  it("lets every phone reach twice the size, and a wider one more", () => {
    expect(wordsLimit(17, 320)).toBe(2);
    expect(wordsLimit(17, 375)).toBeGreaterThan(2.2);
    expect(wordsLimit(17, 430)).toBeGreaterThan(wordsLimit(17, 393));
  });
  it("gives small print more room to grow than body text, and a button a little less", () => {
    expect(wordsLimit(14, 375)).toBeGreaterThan(wordsLimit(17, 375));
    expect(wordsLimit(17, 430, 42)).toBeLessThan(wordsLimit(17, 430));
  });
  it("keeps a fourteen-letter word on one line in a card", () => {
    for (const width of [375, 393, 402, 430, 440]) expect(14 * 0.56 * 17 * wordsLimit(17, width)).toBeLessThanOrEqual(width - 76);
  });
});
