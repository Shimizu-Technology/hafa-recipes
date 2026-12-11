/**
 * Slide to select in the album, as Photos on the iPhone does it (Leon, Dec 11): in Select, a finger put on a photo and
 * moved sideways picks every photo it passes, in the grid's reading order, from the first one to the one under it.
 * The math lives here, apart from the gesture, so it can be checked on its own.
 */

/**
 * How far a finger moves sideways before choosing starts, and up or down before the page scrolls instead. Up or down
 * decides sooner, so a thumb that arcs a little as it scrolls never starts choosing.
 */
export const slop = 12, scrollSlop = 6;
/** How deep the edges are where a held drag scrolls the album, and how far it goes each frame at the very edge. */
export const edge = 64, fastest = 14;

/** A drag in progress: the tile it began on, whether it picks or lets go, and what was picked before it began. */
export interface Drag { start: number; picks: boolean; before: readonly string[] }

/**
 * The tile under a point in the grid, counted in reading order: `columns` across, each a square `size` wide. Off the
 * grid's edges it's the nearest tile, so a drag past the last row or above the first keeps its end. `exact` is for where
 * a drag starts: only on a tile, never in the empty end of the last row.
 */
export function tileAt(x: number, y: number, size: number, count: number, columns = 3, exact = false) {
  if (!count || size <= 0) return -1;
  const column = Math.floor(x / size), row = Math.floor(y / size), index = row * columns + column;
  if (exact) return column >= 0 && column < columns && row >= 0 && index < count ? index : -1;
  const clamped = Math.max(0, Math.min(row, Math.ceil(count / columns) - 1)) * columns + Math.max(0, Math.min(column, columns - 1));
  return Math.min(clamped, count - 1);
}

/** The first tile decides: one that wasn't picked starts a drag that picks; one that was, a drag that lets go. */
export function startDrag(ids: readonly string[], start: number, picked: readonly string[]): Drag {
  return { start, picks: !picked.includes(ids[start]), before: picked };
}

/**
 * What's picked with the finger on tile `at`: every tile from the start to there, in grid order, picked or let go.
 * Each is worked out from what was picked before the drag, so moving back gives tiles their own state again. A tile
 * that can't be picked (a paper) is passed over.
 */
export function dragPicks(drag: Drag, ids: readonly string[], at: number, choosable: (id: string) => boolean) {
  if (at < 0) return [...drag.before];
  const from = Math.min(drag.start, at), to = Math.max(drag.start, at),
    range = ids.slice(from, to + 1).filter(choosable), passed = new Set(range);
  if (!drag.picks) return drag.before.filter((id) => !passed.has(id));
  const had = new Set(drag.before);
  return [...drag.before, ...range.filter((id) => !had.has(id))];
}

/** The same picks in the same order, so nothing is drawn again and no tap is felt. */
export const samePicks = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, n) => id === b[n]);

/**
 * How far to scroll this frame with the finger at `y` in the window, between the album's visible `top` and `bottom`:
 * up (negative) near the top, down near the bottom, faster the closer it is, at full speed past the edge, and not at all
 * in between.
 */
export function edgeSpeed(y: number, top: number, bottom: number) {
  if (bottom - top < edge * 2) return 0;
  const into = y < top + edge ? y - (top + edge) : y > bottom - edge ? y - (bottom - edge) : 0;
  return Math.max(-fastest, Math.min(fastest, Math.round(into / edge * fastest)));
}

/**
 * Where to scroll to next. Going up it stops at the content's top and never past where it already is, so a page resting
 * under a large title (below 0, where iOS keeps it) isn't pulled down to 0. Going down it stops at `end`, the last
 * offset the page has (iOS would scroll past it into nothing, since the album lets it go above 0).
 */
export const nextOffset = (offset: number, speed: number, end = Infinity) =>
  speed < 0 ? Math.max(offset + speed, Math.min(offset, 0)) : Math.min(offset + speed, Math.max(offset, end));
