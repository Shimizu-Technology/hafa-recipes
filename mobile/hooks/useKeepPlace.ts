import { useCallback, useLayoutEffect, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView, View } from 'react-native';

const topOf = (view: View | null | undefined) => (view as unknown as { getBoundingClientRect?: () => { top: number } } | null)?.getBoundingClientRect?.().top;

/**
 * Keeps what was tapped where it was on the screen while something above it opens, closes or changes places (UI-07).
 * `hold(id)` before the change; the scroll view makes up the difference once the change is laid out.
 */
export function useKeepPlace() {
  const scroll = useRef<ScrollView>(null), y = useRef(0);
  const views = useRef(new Map<string, View>());
  const held = useRef<{ id: string; top: number } | null>(null);
  const register = useCallback((id: string, view: View | null) => { if (view) views.current.set(id, view); else views.current.delete(id); }, []);
  const hold = useCallback((id: string) => {
    const top = topOf(views.current.get(id));
    held.current = top === undefined ? null : { id, top };
  }, []);
  useLayoutEffect(() => {
    const before = held.current;
    if (!before) return;
    held.current = null;
    const top = topOf(views.current.get(before.id));
    if (top === undefined || Math.abs(top - before.top) < 1) return;
    y.current = Math.max(0, y.current + top - before.top);
    scroll.current?.scrollTo({ y: y.current, animated: false });
  });
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => { y.current = event.nativeEvent.contentOffset.y; }, []);
  return { scroll, onScroll, register, hold };
}
export type KeepPlace = Pick<ReturnType<typeof useKeepPlace>, 'register' | 'hold'>;
