import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { seatedSections, seatGroceries, type GrocerySeating } from '@/lib/steadyGroceries';
import type { GroceryItem } from '@/types/recipe';

/**
 * Keeps the grocery list still while someone uses it (see lib/steadyGroceries).
 *
 * A visit starts when the tab or the app comes up. `refresh` asks for the
 * latest list; until it answers, and only if nobody has touched the list yet,
 * news may still put the list in order. From then on every row keeps its seat
 * until the person leaves the tab or the app.
 */
export function useSteadyGroceries(
  items: readonly GroceryItem[] | undefined,
  { scope, showChecked, refresh }: { scope: string; showChecked: boolean; refresh: () => Promise<unknown> | undefined },
) {
  const [holding, setHolding] = useState(false);
  const visit = useRef(0);
  const here = useRef(false);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  const arrive = useCallback(() => {
    here.current = true;
    const started = ++visit.current;
    const hold = () => { if (visit.current === started) setHolding(true); };
    void Promise.resolve(latestRefresh.current()).then(hold, hold);
  }, []);
  const leave = useCallback(() => {
    here.current = false;
    visit.current += 1;
    setHolding(false);
  }, []);
  /** A finger is on the list: nothing moves from now on. */
  const hold = useCallback(() => { if (here.current) setHolding(true); }, []);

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

  const seating = useRef<GrocerySeating | null>(null);
  const seated = useMemo(() => {
    seating.current = items ? seatGroceries(holding ? seating.current : null, items, { scope, showChecked }) : null;
    return { sections: seatedSections(seating.current), headers: seating.current?.headers ?? false };
  }, [holding, items, scope, showChecked]);

  return { ...seated, hold };
}
