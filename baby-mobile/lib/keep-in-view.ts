/** A vertical span in window points. */
export type Span = { y: number; height: number };

/**
 * How far a page should scroll down so a note box being typed in shows above the keyboard and the bar docked over the
 * page's bottom, or 0 when it already does. iOS only scrolls a one-line field into view by itself.
 *
 * When the box is first focused its top stays in view too, so a long note opens where it starts. While she types it
 * grows at its end, so its end comes into view, even when the whole box no longer fits.
 */
export function keepInViewBy({ box, page, top, keyboardTop, footer, grown, gap = 12 }: {
  box: Span;
  /** The scroll view's frame. */
  page: Span;
  /** Where content stops being covered at the top (the navigation bar). */
  top: number;
  /** The keyboard's top edge, accessory bar included, when it's up. */
  keyboardTop?: number;
  /** The bar docked over the bottom of the page. */
  footer: number;
  grown: boolean;
  gap?: number;
}) {
  const bottom = Math.min(page.y + page.height, keyboardTop ?? Infinity) - footer - gap;
  const over = box.y + box.height - bottom;
  if (!(over > 0)) return 0;
  if (grown) return over;
  return Math.max(0, Math.min(over, box.y - Math.max(page.y, top) - gap));
}
