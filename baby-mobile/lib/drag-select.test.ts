import { describe, expect, it } from "vitest";
import { dragPicks, edge, edgeSpeed, fastest, nextOffset, samePicks, startDrag, tileAt } from "./drag-select";

// Three across, 100 wide: a, b, c / d, e(paper), f / g, h.
const ids = ["a", "b", "c", "d", "e", "f", "g", "h"], choosable = (id: string) => id !== "e";
const picks = (picked: string[], start: number, at: number) => dragPicks(startDrag(ids, start, picked), ids, at, choosable);

describe("Slide to select, as in Photos (Leon, Dec 11)", () => {
  it("finds the tile under a point in reading order, and the nearest one off the grid", () => {
    expect(tileAt(50, 50, 100, 8)).toBe(0);
    expect(tileAt(250, 150, 100, 8)).toBe(5);
    expect(tileAt(150, 250, 100, 8)).toBe(7);
    // Past the right edge, above the top, below the last row, and in the last row's empty end.
    expect(tileAt(320, 50, 100, 8)).toBe(2);
    expect(tileAt(150, -40, 100, 8)).toBe(1);
    expect(tileAt(50, 900, 100, 8)).toBe(6);
    expect(tileAt(250, 250, 100, 8)).toBe(7);
    expect(tileAt(50, 50, 0, 8)).toBe(-1);
    expect(tileAt(50, 50, 100, 0)).toBe(-1);
  });
  it("starts only on a tile: never off the grid or in the last row's empty end", () => {
    expect(tileAt(250, 250, 100, 8, 3, true)).toBe(-1);
    expect(tileAt(-5, 50, 100, 8, 3, true)).toBe(-1);
    expect(tileAt(50, -5, 100, 8, 3, true)).toBe(-1);
    expect(tileAt(150, 250, 100, 8, 3, true)).toBe(7);
  });
  it("picks from the start tile to the one under the finger, and gives back what it leaves when she moves back", () => {
    expect(picks([], 0, 0)).toEqual(["a"]);
    expect(picks([], 0, 2)).toEqual(["a", "b", "c"]);
    // Down a row takes the rest of this row and the next up to the finger, as reading order goes.
    expect(picks([], 1, 3)).toEqual(["b", "c", "d"]);
    expect(picks([], 1, 7)).toEqual(["b", "c", "d", "f", "g", "h"]);
    // Back up, or before the start: the range runs the other way from the start.
    expect(picks([], 4, 0)).toEqual(["a", "b", "c", "d"]);
    // One she'd picked before stays picked when the range shrinks past it.
    expect(picks(["h"], 0, 1)).toEqual(["h", "a", "b"]);
    expect(picks(["b"], 0, 2)).toEqual(["b", "a", "c"]);
  });
  it("lets go when it starts on a picked tile, and moving back picks again what was picked before", () => {
    const before = ["a", "b", "c", "g"], drag = startDrag(ids, 0, before);
    expect(drag.picks).toBe(false);
    expect(dragPicks(drag, ids, 1, choosable)).toEqual(["c", "g"]);
    expect(dragPicks(drag, ids, 6, choosable)).toEqual([]);
    expect(dragPicks(drag, ids, 0, choosable)).toEqual(["b", "c", "g"]);
  });
  it("passes over a paper: never picked, and never counted", () => {
    expect(picks([], 3, 5)).toEqual(["d", "f"]);
    expect(picks([], 4, 4)).toEqual([]);
    // Starting on one, the drag picks (a paper is never picked).
    expect(startDrag(ids, 4, ["a"]).picks).toBe(true);
  });
  it("keeps what was picked before when the finger is over no tile at all", () => {
    expect(picks([], 7, -1)).toEqual([]);
    expect(picks(["c"], 0, -1)).toEqual(["c"]);
  });
  it("knows the same picks, so nothing is drawn again and no tap is felt", () => {
    expect(samePicks(["a", "b"], ["a", "b"])).toBe(true);
    expect(samePicks(["a", "b"], ["b", "a"])).toBe(false);
    expect(samePicks(["a"], ["a", "b"])).toBe(false);
  });
  it("scrolls only near the top or the bottom edge, faster closer in, and full speed past it", () => {
    const top = 100, bottom = 700;
    expect(edgeSpeed(400, top, bottom)).toBe(0);
    expect(edgeSpeed(top + edge, top, bottom)).toBe(0);
    expect(edgeSpeed(bottom - edge, top, bottom)).toBe(0);
    expect(edgeSpeed(top + edge / 2, top, bottom)).toBe(-fastest / 2);
    expect(edgeSpeed(bottom - edge / 2, top, bottom)).toBe(fastest / 2);
    expect(edgeSpeed(top, top, bottom)).toBe(-fastest);
    expect(edgeSpeed(top - 80, top, bottom)).toBe(-fastest);
    expect(edgeSpeed(bottom + 80, top, bottom)).toBe(fastest);
    // Too small a page to have a middle: it never scrolls by itself.
    expect(edgeSpeed(120, 100, 200)).toBe(0);
  });
  it("scrolls up to the top and no further, and never pulls a page resting under a large title down", () => {
    expect(nextOffset(300, -14)).toBe(286);
    expect(nextOffset(6, -14)).toBe(0);
    expect(nextOffset(0, -14)).toBe(0);
    expect(nextOffset(-96, -14)).toBe(-96);
    expect(nextOffset(-96, 14)).toBe(-82);
    expect(nextOffset(300, 14)).toBe(314);
  });
  it("scrolls down to the page's end and no further, and never pulls a page already past it back", () => {
    expect(nextOffset(380, 14, 390)).toBe(390);
    expect(nextOffset(390, 14, 390)).toBe(390);
    expect(nextOffset(400, 14, 390)).toBe(400);
    expect(nextOffset(395, -14, 390)).toBe(381);
    // A fraction of a frame's speed (a 120-a-second screen) goes a fraction as far.
    expect(nextOffset(100, 7.5, 390)).toBe(107.5);
  });
});
