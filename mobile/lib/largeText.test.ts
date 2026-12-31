import { expect, it } from 'vitest';
import { largestScale } from './largeText';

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
  for (const [title, width] of [['Chicken Kelaguen', 354], ['Chicken Kelaguen', 280], ['Slow-cooked Shakshuka', 280], ['Pharmacopoeia', 280]] as const) {
    const scale = largestScale(28, { text: title, width })!;
    for (const word of title.split(/[\s-]/)) expect(widthOf(word, 28, scale)).toBeLessThanOrEqual(width + 1);
  }
  expect(largestScale(28, { text: 'Rice', width: 354 })).toBe(largestScale(28));
  expect(largestScale(28, { text: 'x'.repeat(60), width: 280 })).toBe(1);
});
