import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { seatedSections, seatGroceries, type GrocerySeating } from '@/lib/steadyGroceries';
import type { GroceryItem } from '@/types/recipe';

/**
 * How long the list has to be quiet before its rows are held. Coming back to the app also sends what was ticked on the
 * widget, and the list that answers should still come in the usual order.
 */
export const QUIET_MS = 1500;

interface Placed { items: readonly GroceryItem[] | undefined; holding: boolean; scope: string; showChecked: boolean; seating: GrocerySeating | null }

/**
 * Keeps the grocery list still while someone uses it (see lib/steadyGroceries).
 *
 * A visit starts when the tab or the app comes up, and asks for the latest list with `refresh`. Until the list is
 * `settled` and quiet, and only if nobody has touched it yet, news may still put it in order. From then on every row
 * keeps its seat until the person leaves the tab or the app.
 */
export function useSteadyGroceries(
  items: readonly GroceryItem[] | undefined,
  { scope, showChecked, settled, refresh }: { scope: string; showChecked: boolean; settled: boolean; refresh: () => void },
) {
  const [visiting, setVisiting] = useState(false);
  const [holding, setHolding] = useState(false);
  const here = useRef(false);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  const arrive = useCallback(() => {
    here.current = true;
    setVisiting(true);
    latestRefresh.current();
  }, []);
  const leave = useCallback(() => {
    here.current = false;
    setVisiting(false);
    setHolding(false);
  }, []);
  /** A finger is on the list: nothing moves from now on. */
  const hold = useCallback(() => { if (here.current) setHolding(true); }, []);

  useEffect(() => {
    if (!visiting || holding || !settled) return;
    const quiet = setTimeout(() => setHolding(true), QUIET_MS);
    return () => clearTimeout(quiet);
  }, [holding, settled, visiting]);

  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    arrive();
    return () => { focused.current = false; leave(); };
  }, [arrive, leave]));
  useEffect(() => {
    // Not "inactive": that's the control center or a banner, and the list is still on screen.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') leave();
      else if (state === 'active' && focused.current && !here.current) arrive();
    });
    return () => subscription.remove();
  }, [arrive, leave]);

  // The order so far is state, set while rendering, so a render React throws away leaves the seats as they were.
  const [placed, setPlaced] = useState<Placed>({ items: undefined, holding, scope, showChecked, seating: null });
  let now = placed;
  if (placed.items !== items || placed.holding !== holding || placed.scope !== scope || placed.showChecked !== showChecked) {
    now = { items, holding, scope, showChecked, seating: items ? seatGroceries(holding ? placed.seating : null, items, { scope, showChecked }) : null };
    setPlaced(now);
  }
  const { seating } = now;
  const sections = useMemo(() => seatedSections(seating), [seating]);

  return { sections, headers: seating?.headers ?? false, hold };
}
