import { expect, it } from 'vitest';
import { iconSize, largestScale, limitFromBase } from './largeText';

it('lets body text grow freely and headings to about the size iOS gives its own', () => {
  for (const size of [11, 13, 15, 17, 18]) expect(largestScale(size)).toBeUndefined();
  for (const [size, top] of [[20, 55], [22, 56], [28, 58], [34, 60]]) expect(largestScale(size)! * size).toBeCloseTo(top, -0.5);
  // Always at least twice the size, or as far as iOS takes the same title.
  expect(largestScale(28)!).toBeGreaterThan(2);
  // Text already past that size isn't shrunk.
  expect(largestScale(80)).toBe(1);
});

it('keeps the longest word of a title on one line', () => {
  // The longest word of each as Figtree Bold draws it, in ems.
  const widths: Record<string, number> = { 'Chicken Kelaguen': 4.29, 'Slow-cooked Shakshuka': 4.93, Pharmacopoeia: 7.13 };
  // A word that is already too wide at the usual size can't be helped by not growing.
  for (const [title, width] of [['Chicken Kelaguen', 354], ['Chicken Kelaguen', 280], ['Slow-cooked Shakshuka', 280], ['Pharmacopoeia', 330]] as const) {
    const scale = largestScale(28, 1.3, { text: title, width })!;
    if (scale > 1) expect(widths[title] * 28 * 1.3 * scale).toBeLessThanOrEqual(width);
  }
  expect(largestScale(28, 1, { text: 'Rice', width: 354 })).toBe(largestScale(28));
  expect(largestScale(28, 1, { text: 'x'.repeat(60), width: 280 })).toBe(1);
});

it('leaves body text alone unless its longest word would break', () => {
  expect(largestScale(17)).toBeUndefined();
  expect(largestScale(17, 1, { text: 'Large pot', width: 338 })).toBeUndefined();
  // A wide word in a list row, at a size only the largest setting reaches.
  expect(largestScale(15, 1, { text: 'Charred Mushrooms', width: 269 })! * 15 * 5.35).toBeLessThanOrEqual(269);
  const scale = largestScale(17, 1, { text: 'Instant-read thermometer', width: 338 })!;
  expect(scale).toBeGreaterThan(2.5);
  expect(6.1 * 17 * scale).toBeLessThanOrEqual(338);
});

it("counts the app's text size toward a fixed limit, and on top of the large-text one", () => {
  expect(limitFromBase(1.6, 1)).toBe(1.6);
  expect(limitFromBase(1.6, 1.3)! * 1.3).toBeCloseTo(1.6, 1);
  expect(limitFromBase(1.1, 1.3)).toBe(1);
  expect(limitFromBase(undefined, 1.3)).toBeUndefined();
  expect(largestScale(28, 1.3)).toBe(largestScale(28, 1));
});

it('grows an icon with the words beside it, and never past its 44-point target', () => {
  expect(iconSize(24, 0.8)).toBe(24);
  expect(iconSize(14, 1.3)).toBe(18);
  expect(iconSize(24, 3.57)).toBe(38);
});
