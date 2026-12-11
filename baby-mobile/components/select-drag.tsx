import { useMemo, useRef, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { View, type HostInstance, type ScrollView, type ViewStyle } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView, type GestureUpdateEvent, type PanGestureHandlerEventPayload } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tap } from "@/components/ui";
import { dragPicks, edgeSpeed, nextOffset, samePicks, slop, startDrag, tileAt, type Drag } from "../lib/drag-select";

type Moved = GestureUpdateEvent<PanGestureHandlerEventPayload>;
/** A compact bar's height under the status bar: what a large title shrinks to once the page has scrolled. */
const bar = 44;
interface Held { was: Drag; from: string; last: readonly string[]; x: number; y: number; top: number; bottom: number; base?: number; frame?: number }

/**
 * The album's grid, with slide to select (lib/drag-select.ts): while `on`, a finger moved sideways from a tile picks or
 * lets go of each tile it passes, and one moved up or down first scrolls as always. Held near the top or the bottom, it
 * scrolls the page for her and keeps going. Tiles are found from the grid's width and the finger, not from each tile.
 * Off, the grid is just the grid: a tap opens, a long press peeks.
 */
export function SelectDrag({ on, ids, picked, choosable, onPick, scroller, offset, cover, testID, style, children }: {
  on: boolean; ids: readonly string[]; picked: readonly string[]; choosable: (id: string) => boolean; onPick: (next: string[]) => void;
  /** The page's scroll view, and where it's scrolled to (Screen's `onScrollY`), to scroll near the edges. */
  scroller: RefObject<ScrollView | null>; offset: MutableRefObject<number>;
  /** What's docked over the bottom of the page (Select's footer), so scrolling starts above it. */
  cover?: RefObject<View | null>; testID?: string; style?: ViewStyle; children: ReactNode;
}) {
  const insets = useSafeAreaInsets(), grid = useRef<View>(null), size = useRef(0), now = useRef({ on, ids, picked, choosable, onPick });
  now.current = { on, ids, picked, choosable, onPick };
  // One drag's own state, kept here and not drawn, so only the tiles whose tick changes are drawn again.
  const held = useRef<Held | null>(null), hands = useRef<{ start: (e: Moved) => void; move: (e: Moved) => void; end: () => void }>(null!);
  hands.current = {
    start(e) {
      const { on, ids, picked } = now.current, at = on ? tileAt(e.x - e.translationX, e.y - e.translationY, size.current, ids.length, 3, true) : -1;
      if (at < 0) return;
      const one: Held = held.current = { was: startDrag(ids, at, picked), from: ids[at], last: picked, x: e.x, y: e.absoluteY, top: -Infinity, bottom: Infinity };
      // Where the page shows the album, and where the grid sits in it, read once: neither moves while she holds it.
      // `getInnerViewRef` is ScrollView's own (its JS has it; its types don't yet): the content the grid sits in.
      const page = scroller.current, content = (page as { getInnerViewRef?: () => HostInstance | null } | null)?.getInnerViewRef?.();
      page?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
        one.top = Math.max(y, insets.top + bar);
        one.bottom = Math.min(one.bottom, y + height);
        if (content) grid.current?.measureLayout(content, (_left, inContent) => { one.base = y + inContent; });
      });
      cover?.current?.measureInWindow((_x, y) => { one.bottom = Math.min(one.bottom, y); });
      hands.current.move(e);
    },
    move(e) {
      const one = held.current;
      if (!one) return;
      one.x = e.x;
      one.y = e.absoluteY;
      // Where the page is scrolled to, from where the finger is on the screen and on the grid: exact, even resting under a
      // large title before anything has scrolled.
      if (one.base !== undefined) offset.current = one.base - (e.absoluteY - e.y);
      pickAt(e.x, e.y);
      if (one.frame === undefined && one.base !== undefined && edgeSpeed(one.y, one.top, one.bottom)) one.frame = requestAnimationFrame(scroll);
    },
    end() {
      if (held.current?.frame !== undefined) cancelAnimationFrame(held.current.frame);
      held.current = null;
    },
  };
  /** Picks from the start to the tile under (x, y) in the grid, with a light tap each time the count changes. */
  function pickAt(x: number, y: number) {
    const one = held.current, { on, ids, choosable, onPick } = now.current, start = one ? ids.indexOf(one.from) : -1;
    // Select is done, or the tile she started on has gone (taken back): the drag ends where it is.
    if (!one || !on || start < 0) return hands.current.end();
    const next = dragPicks({ ...one.was, start }, ids, tileAt(x, y, size.current, ids.length), choosable);
    if (samePicks(next, one.last)) return;
    if (next.length !== one.last.length) tap();
    one.last = next;
    onPick(next);
  }
  /** A frame of scrolling at the edge, and the picks under the finger as the grid moves under it. */
  function scroll() {
    const one = held.current;
    if (!one || one.base === undefined) return;
    one.frame = undefined;
    const speed = edgeSpeed(one.y, one.top, one.bottom);
    if (!speed) return;
    scroller.current?.scrollTo({ y: nextOffset(offset.current, speed), animated: false });
    pickAt(one.x, one.y - one.base + offset.current);
    if (held.current === one) one.frame = requestAnimationFrame(scroll);
  }
  // Sideways first starts it, up or down first fails it so the page scrolls (Photos' own rule); then any way extends it.
  const pan = useMemo(() => Gesture.Pan().runOnJS(true).enabled(on).activeOffsetX([-slop, slop]).failOffsetY([-slop, slop])
    .onStart((e) => hands.current.start(e)).onUpdate((e) => hands.current.move(e)).onFinalize(() => hands.current.end()), [on]);
  return <GestureHandlerRootView style={{}}>
    <GestureDetector gesture={pan}>
      <View ref={grid} testID={testID} style={style} onLayout={(e) => { size.current = e.nativeEvent.layout.width / 3; }}>{children}</View>
    </GestureDetector>
  </GestureHandlerRootView>;
}
