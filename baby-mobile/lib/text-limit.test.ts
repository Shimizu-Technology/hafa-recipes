import { describe, expect, it } from "vitest";
import { longestRun, wordLimit, wordsLimit, wordsScale } from "./text-limit";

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
  it("gives room the size the words are really drawn at", () => {
    expect(wordsScale(17, 1.2, 375)).toBe(1.2);
    expect(wordsScale(17, 3.1, 375)).toBe(wordsLimit(17, 375));
  });
  it("holds back only words too long for a line, and no further than one and a half times", () => {
    const body = { size: 17, width: 375, limit: wordsLimit(17, 375) }, heading = { size: 24, width: 375, limit: 2, face: "display" as const };
    expect(wordLimit("Contraction timer", body)).toBe(body.limit);
    // Each word's real width at the size it's then drawn, measured from the font files: it fits the 299 points in a card.
    for (const [words, em, face, size] of [["Recommendations can change", 8.72, "regular", 17], ["Recommendations can change", 8.72, "regular", 14], ["Contraction timer", 5.56, "regular", 17],
      ["Immunizations", 7.06, "semibold", 17], ["Cholecalciferol (vitamin D3) infant drops", 6.57, "display", 24], ["Language/Communication Milestones", 7.07, "display", 24]] as const) {
      const limit = wordLimit(words, { size, width: 375, limit: size === 24 ? 2 : wordsLimit(size, 375), face });
      expect(em * size * limit, words).toBeLessThanOrEqual(299);
      // And no smaller than it has to be.
      if (limit < (size === 24 ? 2 : wordsLimit(size, 375))) expect(em * size * limit, words).toBeGreaterThan(280);
    }
    // In a button with its icon.
    expect(6.75 * 17 * wordLimit("Add a measurement", { ...body, limit: 2, face: "semibold", inside: 72 })).toBeLessThan(228);
    expect(wordLimit("Breast milk, 2-month well-visit", heading)).toBe(2);
    expect(wordLimit("supercalifragilisticexpialidocious", body)).toBe(1.5);
    expect(wordLimit("", body)).toBe(body.limit);
    expect(wordLimit("Recommendations", { ...body, limit: 1.4 })).toBe(1.4);
    expect(wordLimit("Recommendations", { ...body, width: NaN })).toBe(body.limit);
    // React Native's 0 is no limit at all, and a word can still need one.
    expect(wordLimit("Recommendations", { ...body, limit: 0 })).toBeLessThan(body.limit);
  });
  it("measures what a line can't break: a no-break space holds, and a script without spaces or an emoji doesn't", () => {
    expect(longestRun("Measurements\u00a0· 3")).toBeGreaterThan(longestRun("Measurements · 3"));
    expect(longestRun("a well-visit")).toBe(longestRun("well-"));
    expect(longestRun("赤ちゃんは今日も元気にミルクを飲みました。👨‍👩‍👧‍👦👨‍👩‍👧‍👦")).toBe(0);
    expect(longestRun("Hello👨‍👩‍👧‍👦")).toBe(longestRun("Hello"));
    // The longest note the app keeps.
    expect(longestRun("a ".repeat(50_000))).toBe(longestRun("a"));
  });
  it("keeps a fourteen-letter word on one line in a card", () => {
    for (const width of [375, 393, 402, 430, 440]) expect(14 * 0.56 * 17 * wordsLimit(17, width)).toBeLessThanOrEqual(width - 76);
  });
});
