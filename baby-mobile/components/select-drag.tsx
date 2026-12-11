import { useEffect, useMemo, useRef, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { Platform, View, type HostInstance, type ScrollView, type ViewStyle } from "react-native";
import { Gesture, GestureDetector, type GestureUpdateEvent, type PanGestureHandlerEventPayload } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FOOTER_TOP, tap } from "@/components/ui";
import { dragPicks, edgeSpeed, nextOffset, samePicks, scrollSlop, slop, startDrag, tileAt, type Drag } from "../lib/drag-select";

type Moved = GestureUpdateEvent<PanGestureHandlerEventPayload>;
/** A compact bar's height under the status bar: what a large title shrinks to once the page has scrolled. */
const bar = 44;
/** One frame at 60 a second, and the longest gap counted between two (a stall doesn't jump the page). */
const frameMs = 1000 / 60, longestFrame = 50;
interface Held {
  was: Drag; from: string; last: readonly string[];
  /** The finger: across the grid, down the window, and down the grid, at its last move. */
  x: number; y: number; local: number;
  top: number; bottom: number; base?: number; end?: number; frame?: number; tick?: number;
}

/**
 * The album's grid, with slide to select (lib/drag-select.ts): while `on`, a finger moved sideways from a tile picks or
 * lets go of each tile it passes, and one moved up or down first scrolls as always. Held near the top or the bottom, it
 * scrolls the page for her and keeps going. Tiles are found from the grid's width and the finger, not from each tile.
 * Off, the grid is just the grid: a tap opens, a long press peeks.
 */
export function SelectDrag({ on, ids, picked, choosable, onPick, onHold, scroller, offset, cover, testID, style, children }: {
  on: boolean; ids: readonly string[]; picked: readonly string[]; choosable: (id: string) => boolean; onPick: (next: string[]) => void;
  /** A drag has started or ended: the page holds still under it (Screen's `scrollEnabled`), so it never takes the drag. */
  onHold?: (holding: boolean) => void;
  /** The page's scroll view, and where it's scrolled to (Screen's `onScrollY`), to scroll near the edges. */
  scroller: RefObject<ScrollView | null>; offset: MutableRefObject<number>;
  /** What's docked over the bottom of the page (Select's footer), so scrolling starts above it. */
  cover?: RefObject<View | null>; testID?: string; style?: ViewStyle; children: ReactNode;
}) {
  const insets = useSafeAreaInsets(), grid = useRef<View>(null), size = useRef(0), now = useRef({ on, ids, picked, choosable, onPick, onHold });
  now.current = { on, ids, picked, choosable, onPick, onHold };
  // One drag's own state, kept here and not drawn, so only the tiles whose tick changes are drawn again. Where the finger
  // went down is kept apart: the pan counts its travel again from 0 when the drag starts, a slop along.
  const held = useRef<Held | null>(null), down = useRef<{ x: number; y: number } | null>(null),
    hands = useRef<{ begin: (at: { x: number; y: number }) => void; start: (e: Moved) => void; move: (e: Moved) => void; end: () => void }>(null!);
  hands.current = {
    begin({ x, y }) { down.current = { x, y }; },
    start(e) {
      const { on, ids, picked } = now.current, from = down.current ?? e, at = on ? tileAt(from.x, from.y, size.current, ids.length, 3, true) : -1;
      if (at < 0) return;
      const one: Held = held.current = { was: startDrag(ids, at, picked), from: ids[at], last: picked, x: e.x, y: e.absoluteY, local: e.y, top: -Infinity, bottom: Infinity };
      now.current.onHold?.(true);
      // Where the page shows the album, where the grid sits in it, and how far it goes, read once: none of it moves while
      // she holds it. Each answer comes later, so each one checks it's still this drag, and starts scrolling if she's
      // already resting at an edge.
      // `getInnerViewRef` is ScrollView's own (its JS has it; its types don't yet): the content the grid sits in.
      const page = scroller.current, content = (page as { getInnerViewRef?: () => HostInstance | null } | null)?.getInnerViewRef?.();
      page?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
        if (held.current !== one) return;
        one.top = Math.max(y, insets.top + bar);
        one.bottom = Math.min(one.bottom, y + height);
        // The last offset the page has: its content less what shows, plus the room iOS leaves for the home indicator.
        content?.measureInWindow((_left, _top, _across, tall) => {
          one.end = Math.max(0, tall - height + (Platform.OS === "ios" ? insets.bottom : 0));
          follow(one);
        });
        if (content) grid.current?.measureLayout(content, (_left, inContent) => {
          if (held.current !== one) return;
          one.base = y + inContent;
          locate(one);
          follow(one);
        });
        follow(one);
      });
      // The footer's own top is above its content.
      cover?.current?.measureInWindow((_x, y) => { one.bottom = Math.min(one.bottom, y - FOOTER_TOP); follow(one); });
      hands.current.move(e);
    },
    move(e) {
      const one = held.current;
      if (!one) return;
      one.x = e.x;
      one.y = e.absoluteY;
      one.local = e.y;
      locate(one);
      pickAt(e.x, e.y);
      follow(one);
    },
    end() {
      down.current = null;
      const one = held.current;
      if (!one) return;
      if (one.frame !== undefined) cancelAnimationFrame(one.frame);
      held.current = null;
      now.current.onHold?.(false);
    },
  };
  // Gone mid-drag (Select's grid emptied, or the page closed): no scrolling left running behind it.
  useEffect(() => () => hands.current.end(), []);
  // Select turned off with a finger still down: let go now, not when the gesture's own cancel arrives.
  useEffect(() => { if (!on) hands.current.end(); }, [on]);
  /**
   * Where the page is scrolled to, from where the finger is on the screen and on the grid: exact, even resting under a
   * large title before anything has scrolled.
   */
  function locate(one: Held) {
    if (one.base !== undefined) offset.current = one.base - (one.y - one.local);
  }
  /** Scrolls for her while she holds the drag at an edge, once the page is measured. */
  function follow(one: Held) {
    if (held.current !== one || one.frame !== undefined || one.base === undefined || one.end === undefined) return;
    if (edgeSpeed(one.y, one.top, one.bottom)) one.frame = requestAnimationFrame(scroll);
  }
  /** Picks from the start to the tile under (x, y) in the grid, with a light tap each time the count changes. */
  function pickAt(x: number, y: number) {
    const one = held.current, { on, ids, choosable, onPick } = now.current, start = one ? ids.indexOf(one.from) : -1;
    // Select is done, or the tile she started on has gone (taken back): the drag ends where it is.
    if (!one || !on || start < 0) return hands.current.end();
    const at = tileAt(x, y, size.current, ids.length);
    // No grid to be over (it's being laid out again): what's picked stays.
    if (at < 0) return;
    const next = dragPicks({ ...one.was, start }, ids, at, choosable);
    if (samePicks(next, one.last)) return;
    if (next.length !== one.last.length) tap();
    one.last = next;
    onPick(next);
  }
  /** A frame of scrolling at the edge, and the picks under the finger as the grid moves under it. */
  function scroll(time: number) {
    const one = held.current;
    if (!one || one.base === undefined || one.end === undefined) return;
    one.frame = undefined;
    if (!now.current.on) return hands.current.end();
    const speed = edgeSpeed(one.y, one.top, one.bottom);
    if (!speed) { one.tick = undefined; return; }
    // As far as the time since the last frame asks, so it scrolls as fast on a 120-a-second screen as on a 60.
    const frames = one.tick === undefined ? 1 : Math.min(time - one.tick, longestFrame) / frameMs,
      next = nextOffset(offset.current, speed * frames, one.end);
    one.tick = time;
    // At the top (a large title's resting place included) or the end there's nothing to do: iOS would put a page under
    // a large title at 0, and fold the title.
    if (next !== offset.current) {
      offset.current = next;
      scroller.current?.scrollTo({ y: next, animated: false });
      pickAt(one.x, one.y - one.base + next);
    }
    if (held.current === one) one.frame = requestAnimationFrame(scroll);
  }
  // Sideways first starts it, up or down first fails it so the page scrolls (Photos' own rule); then any way extends it.
  const pan = useMemo(() => Gesture.Pan().runOnJS(true).enabled(on).activeOffsetX([-slop, slop]).failOffsetY([-scrollSlop, scrollSlop])
    .onBegin((e) => hands.current.begin(e)).onStart((e) => hands.current.start(e)).onUpdate((e) => hands.current.move(e))
    .onFinalize(() => hands.current.end()), [on]);
  return <GestureDetector gesture={pan}>
    <View ref={grid} testID={testID} style={style} onLayout={(e) => { size.current = e.nativeEvent.layout.width / 3; }}>{children}</View>
  </GestureDetector>;
}
