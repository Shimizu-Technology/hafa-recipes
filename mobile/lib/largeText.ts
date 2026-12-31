/**
 * How far text follows the phone's text size. Body text has no limit. Headings already start large, so they
 * grow to about the sizes iOS gives its own titles; without this a 28pt title reaches 87pt and breaks mid-word.
 */
const HEADING_TOPS: readonly (readonly [from: number, top: number])[] = [[34, 60], [28, 58], [22, 56], [20, 55]];
/** Average letter width of the heading faces, as a share of the point size. */
const LETTER = 0.62;

/** `maxFontSizeMultiplier` for text of this size, or undefined when it may grow freely. */
export function largestScale(size: number, fit?: { text: string; width: number }): number | undefined {
  const heading = HEADING_TOPS.find(([from]) => size >= from);
  if (!heading) return undefined;
  let top = heading[1];
  if (fit) {
    const longest = Math.max(1, ...fit.text.split(/[\s-]+/).map((word) => word.length));
    top = Math.min(top, fit.width / (longest * LETTER));
  }
  return Math.max(1, Math.round((top / size) * 100) / 100);
}
