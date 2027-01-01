/**
 * How far text follows the phone's text size. Body text has no limit. Large text (titles, a big step, a timer)
 * already starts large, so it grows to about the sizes iOS gives its own titles, and stays the larger of the two;
 * without this a 28pt title reaches 87pt and breaks mid-word.
 */
const LARGE_TOPS: readonly (readonly [from: number, top: number])[] = [[34, 60], [28, 58], [22, 56], [20, 55]];
/** Average letter width of the title faces, as a share of the point size. */
const LETTER = 0.62;
/** The same for body text, which is lighter. */
const BODY_LETTER = 0.6;

/**
 * `maxFontSizeMultiplier` for text designed at `base`, or undefined when it may grow freely.
 * The app's own text size (`appScale`) is already in the font size, so it comes on top of the limit.
 */
export function largestScale(base: number, appScale = 1, fit?: { text: string; width: number }): number | undefined {
  const large = LARGE_TOPS.find(([from]) => base >= from);
  if (!large && !fit) return undefined;
  let scale = large ? large[1] / base : Infinity;
  if (fit) {
    const longest = Math.max(1, ...fit.text.split(/[\s-]+/).map((word) => word.length));
    scale = Math.min(scale, fit.width / (longest * (large ? LETTER : BODY_LETTER) * base * appScale));
  }
  // Nothing in the phone's settings goes past this, so it isn't a limit.
  if (!large && scale > 3.2) return undefined;
  return Math.max(1, Math.round(scale * 100) / 100);
}

/** A caller's own limit is on the designed size, so the app's text size counts toward it. */
export function limitFromBase(limit: number | null | undefined, appScale: number): number | null | undefined {
  return limit ? Math.max(1, Math.round((limit / appScale) * 100) / 100) : limit;
}
