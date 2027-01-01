/** The sides of a page and of a card in it, both ways: what a line in a card doesn't get (ui.tsx's `space`). */
const AROUND = 76;
/** A long everyday word here ("circumference", "overwhelming") and a little over, and how wide DM Sans draws a letter as a share of the point size. */
const LETTERS = 14, LETTER = 0.56;
/**
 * How far words designed at `size` grow with her text size on a phone this wide: as far as she's set it, up to where a
 * long word no longer fits on a line in a card and breaks in two ("circumferenc/e"). The same for every word of a size,
 * so neighbours match. Never under twice the size. `inside` is any further room a button or tile takes.
 */
export function wordsLimit(size: number, windowWidth: number, inside = 0): number {
  if (!Number.isFinite(windowWidth)) return 2;
  return Math.max(2, Math.floor(((windowWidth - AROUND - inside) / (size * LETTERS * LETTER)) * 100) / 100);
}
/** How wide each face draws a letter, at its widest in the words used here, as a share of the point size. */
const FACE = { regular: 0.55, semibold: 0.57, display: 0.51 };
/**
 * `limit`, or less where the longest of these very words would break in two at it ("Recommendatio/ns", "measuremen/t"):
 * no bigger than keeps it whole on one line in a card. M and W count as a letter and a half. Most words have room, so they
 * and their neighbours keep `limit`. Never under one and a half times the size.
 */
export function wordLimit(words: string, { size, width, limit, face = "regular", inside = 0 }: { size: number; width: number; limit: number; face?: keyof typeof FACE; inside?: number }): number {
  const longest = Math.max(0, ...words.split(/[\s\-–—/]+/).map((word) => word.length + (word.match(/[mw]/gi)?.length ?? 0) / 2));
  if (!longest || !Number.isFinite(width)) return limit;
  return Math.min(limit, Math.max(1.5, Math.floor(((width - AROUND - inside) / (size * longest * FACE[face])) * 100) / 100));
}
/** How much bigger words designed at `size` are drawn now, for room that's worked out from them. */
export function wordsScale(size: number, fontScale: number, windowWidth: number, inside = 0): number {
  return Math.min(fontScale, wordsLimit(size, windowWidth, inside));
}
