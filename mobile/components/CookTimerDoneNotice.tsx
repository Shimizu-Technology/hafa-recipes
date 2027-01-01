/**
 * Says a cook timer finished when nothing else will: outside cook mode, with no alert held by the phone
 * (notifications off). Cook mode has its own alert, and a scheduled one shows and sounds by itself.
 */
import { useEffect, useRef } from 'react';
import { Vibration } from 'react-native';
import { useRouter } from 'expo-router';

import { openCookTimer } from '@/components/CookTimerAccessory';
import { useTimerContext } from '@/contexts/TimerContext';
import { cookTimerScope, hasScheduledAlert } from '@/hooks/useBackgroundTimer';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { findNewlyCompletedTimers, timerStep } from '@/lib/cookModeTimers';
import { recipeScope } from '@/lib/recipeQueryScope';
import { hideToast, showToast } from '@/lib/toast';
import { heavyHaptic } from '@/utils/haptics';

/** Long enough to be seen from across the kitchen. */
const NOTICE_MS = 20_000;

export function CookTimerDoneNotice() {
  const { timers, isInCookMode } = useTimerContext();
  const generation = useRecipeOwnerGeneration();
  const router = useRouter();
  const previous = useRef(timers);
  const shown = useRef<number | null>(null);
  // The notice names a recipe, so it leaves with its account. Cook mode shows the timer itself.
  useEffect(() => () => {
    if (shown.current !== null) hideToast(shown.current);
    shown.current = null;
  }, [generation, isInCookMode]);
  useEffect(() => {
    const before = previous.current;
    previous.current = timers;
    if (isInCookMode) return;
    const done = findNewlyCompletedTimers(before, timers).map((key) => timers.get(key)!)
      .filter((timer) => !hasScheduledAlert(cookTimerScope(generation, timer.recipeId), timer.stepIndex));
    if (!done.length) return;
    heavyHaptic();
    Vibration.vibrate([0, 500, 200, 500, 200, 500]);
    const [timer] = done;
    shown.current = showToast({
      message: done.length > 1 ? `${done.length} timers done` : `Timer done: step ${timerStep(timer.stepIndex) + 1}, ${timer.recipeTitle}`,
      actionLabel: 'Open', duration: NOTICE_MS,
      onAction: () => { if (generation === recipeScope()) openCookTimer(router, timer); },
    });
  }, [timers, isInCookMode, generation, router]);
  return null;
}
