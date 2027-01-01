import { expect, it } from 'vitest';
import { largestScale, limitFromBase } from './largeText';

it('lets body text grow freely and headings to about the size iOS gives its own', () => {
  for (const size of [11, 13, 15, 17, 18]) expect(largestScale(size)).toBeUndefined();
  for (const [size, top] of [[20, 55], [22, 56], [28, 58], [34, 60]]) expect(largestScale(size)! * size).toBeCloseTo(top, -0.5);
  // Always at least twice the size, or as far as iOS takes the same title.
  expect(largestScale(28)!).toBeGreaterThan(2);
  // Text already past that size isn't shrunk.
  expect(largestScale(80)).toBe(1);
});

it('keeps the longest word of a title on one line', () => {
  const widthOf = (word: string, size: number, scale: number) => word.length * 0.62 * size * scale;
  // A word that is already too wide at the usual size can't be helped by not growing.
  for (const [title, width] of [['Chicken Kelaguen', 354], ['Chicken Kelaguen', 280], ['Slow-cooked Shakshuka', 280], ['Pharmacopoeia', 330]] as const) {
    const scale = largestScale(28, 1.3, { text: title, width })!;
    if (scale > 1) for (const word of title.split(/[\s-]/)) expect(widthOf(word, 28 * 1.3, scale)).toBeLessThanOrEqual(width + 1);
  }
  expect(largestScale(28, 1, { text: 'Rice', width: 354 })).toBe(largestScale(28));
  expect(largestScale(28, 1, { text: 'x'.repeat(60), width: 280 })).toBe(1);
});

it('leaves body text alone unless its longest word would break', () => {
  expect(largestScale(17)).toBeUndefined();
  expect(largestScale(17, 1, { text: 'Large pot', width: 338 })).toBeUndefined();
  const scale = largestScale(17, 1, { text: 'Instant-read thermometer', width: 338 })!;
  expect(scale).toBeGreaterThan(2.5);
  expect(11 * 0.6 * 17 * scale).toBeLessThanOrEqual(339);
});

it("counts the app's text size toward a fixed limit, and on top of the large-text one", () => {
  expect(limitFromBase(1.6, 1)).toBe(1.6);
  expect(limitFromBase(1.6, 1.3)! * 1.3).toBeCloseTo(1.6, 1);
  expect(limitFromBase(1.1, 1.3)).toBe(1);
  expect(limitFromBase(undefined, 1.3)).toBeUndefined();
  expect(largestScale(28, 1.3)).toBe(largestScale(28, 1));
});
