/** A bar that stays on screen stops growing here, so the page under it stays readable. Its words take a second line before they shrink. */
export const PINNED_TEXT_SCALE = 1.6;

/**
 * How far text follows the phone's text size. Body text has no limit. Large text (titles, a big step, a timer)
 * already starts large, so it grows to about the sizes iOS gives its own titles, and stays the larger of the two;
 * without this a 28pt title reaches 87pt and breaks mid-word.
 */
const LARGE_TOPS: readonly (readonly [from: number, top: number])[] = [[34, 60], [28, 58], [22, 56], [20, 55]];
/** How wide the wider of Figtree Bold and the recipe titles' Fraunces draws a letter, as a share of the point size. */
const LETTER_WIDTHS: readonly (readonly [letters: string, width: number])[] = [
  [".,:;'’", 0.28], ['iljI', 0.34], ['frt1()-/', 0.41], ['szFJL', 0.53], ['mM½', 0.87], ['w', 0.83], ['W', 0.98], ['NHOQ', 0.78], ['ACDGKUVX&', 0.72],
];
const LETTER = 0.6;
/** Room for rounding, so a word that only just fits isn't the one that breaks. */
const SLACK = 1.03;

function wordWidth(word: string): number {
  let width = 0;
  for (const letter of word.normalize('NFC')) width += LETTER_WIDTHS.find(([letters]) => letters.includes(letter))?.[1] ?? LETTER;
  return width * SLACK;
}

/**
 * `maxFontSizeMultiplier` for text designed at `base`, or undefined when it may grow freely.
 * The app's own text size (`appScale`) is already in the font size, so it comes on top of the limit.
 */
export function largestScale(base: number, appScale = 1, fit?: { text: string; width: number }): number | undefined {
  const large = LARGE_TOPS.find(([from]) => base >= from);
  if (!large && !fit) return undefined;
  let scale = large ? large[1] / base : Infinity;
  if (fit) {
    const widest = Math.max(...fit.text.split(/[^\S\u00a0]+|(?<=-)/).map(wordWidth), LETTER);
    scale = Math.min(scale, fit.width / (widest * base * appScale));
  }
  // iOS's largest setting is 3.57 and the app's own adds up to 1.3, so past both it isn't a limit.
  if (!large && scale > 4.65) return undefined;
  return Math.max(1, Math.round(scale * 100) / 100);
}

/** An icon beside words grows with them as far as a 44-point target has room for. */
export const iconSize = (size: number, textScale: number) => Math.round(size * Math.min(Math.max(textScale, 1), PINNED_TEXT_SCALE));

/** A caller's own limit is on the designed size, so the app's text size counts toward it. */
export function limitFromBase(limit: number | null | undefined, appScale: number): number | null | undefined {
  return limit ? Math.max(1, Math.round((limit / appScale) * 100) / 100) : limit;
}
