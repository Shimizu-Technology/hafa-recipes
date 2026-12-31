/** A vertical span in window points. */
export type Span = { y: number; height: number };

/**
 * How far a page should scroll down so a note box being typed in shows above the keyboard and the bar docked over the
 * page's bottom, or 0 when it already does. iOS only scrolls a one-line field into view by itself, and only
 * above the keyboard, not a bar docked over the page.
 *
 * When the box is first focused its top stays in view too, so a long note opens where it starts. As she types it grows,
 * and the page scrolls by as much as it grew: typing at its end keeps the end in view, and a line added in the middle
 * of a long note leaves the line she's on where it was.
 */
export function keepInViewBy({ box, page, top, keyboardTop, footer, grew, gap = 12 }: {
  box: Span;
  /** The scroll view's frame. */
  page: Span;
  /** Where content stops being covered at the top (the navigation bar). */
  top: number;
  /** The keyboard's top edge, accessory bar included, when it's up. */
  keyboardTop?: number;
  /** The bar docked over the bottom of the page. */
  footer: number;
  /** How much taller the box is than when last kept in view; absent when it's just been focused. */
  grew?: number;
  gap?: number;
}) {
  const bottom = Math.min(page.y + page.height, keyboardTop ?? Infinity) - footer - gap;
  const over = box.y + box.height - bottom;
  if (!(over > 0)) return 0;
  if (grew !== undefined) return Math.max(0, Math.min(over, grew));
  return Math.max(0, Math.min(over, box.y - Math.max(page.y, top) - gap));
}
