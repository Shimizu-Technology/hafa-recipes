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
/** DM Sans's own width for each letter, a to z, in hundredths of the point size, and how much wider the other faces draw the same words at most. */
const WIDTHS = [54, 63, 57, 63, 57, 34, 56, 58, 24, 24, 50, 22, 89, 57, 59, 63, 63, 37, 50, 39, 57, 53, 76, 50, 56, 46], FACE = { regular: 1.02, semibold: 1.07, display: 1 };
/**
 * The widest run of these words that can't wrap, as a share of the point size. A line can end at a space, a dash or a
 * slash, and between any two characters of a script written without spaces (or emoji); never at a no-break space.
 */
export function longestRun(words: string): number {
  let run = 0, longest = 0;
  for (let i = 0; i < words.length; i++) {
    const code = words.charCodeAt(i), letter = code | 32;
    // Spaces and line breaks; then anything past the Latin letters, apart from curly quotes and "…".
    if (code <= 32 || (code > 0x24f && !(code >= 0x2018 && code <= 0x2026))) { run = 0; continue; }
    run += letter >= 97 && letter <= 122 ? (code >= 97 ? WIDTHS[code - 97]! : code === 77 || code === 87 ? 95 : 68) : code >= 48 && code <= 57 ? 65 : code >= 0xc0 ? 62 : 30;
    if (run > longest) longest = run;
    if (code === 45 || code === 47) run = 0;
  }
  return longest / 100;
}
/**
 * `limit`, or less where the longest of these very words would break in two at it ("Recommendatio/ns", "measuremen/t"):
 * no bigger than keeps it whole on one line in a card. Most words have room, so they and their neighbours keep `limit`.
 * Never under one and a half times the size, so a web address still wraps. A `limit` of 0 is React Native's for none.
 */
export function wordLimit(words: string, { size, width, limit, face = "regular", inside = 0 }: { size: number; width: number; limit: number; face?: keyof typeof FACE; inside?: number }): number {
  const run = longestRun(words) * FACE[face];
  if (!run || !Number.isFinite(width)) return limit;
  return Math.min(limit || Infinity, Math.max(1.5, Math.floor(((width - AROUND - inside) / (size * run)) * 100) / 100));
}
/** How much bigger words designed at `size` are drawn now, for room that's worked out from them. */
export function wordsScale(size: number, fontScale: number, windowWidth: number, inside = 0): number {
  return Math.min(fontScale, wordsLimit(size, windowWidth, inside));
}
