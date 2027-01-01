/** What the floating timer pill shows and does. */

import React from 'react';
import { useRouter } from 'expo-router';

import { useTimerContext } from '@/contexts/TimerContext';
import { currentCookModeScope, suggestCookModeStep } from '@/lib/cookModeProgress';
import { cancelTimerAlert, cookTimerScope } from '@/hooks/useBackgroundTimer';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { cookTimerPlace, orderCookTimers, timerStep, type CookTimer } from '@/lib/cookModeTimers';
import { lightHaptic } from '@/utils/haptics';

/** 4:05, and 3:00:00 once there are hours: 180:00 takes working out. */
export function formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, rest = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Opens cook mode at a timer's step, with its recipe underneath. */
export function openCookTimer(router: ReturnType<typeof useRouter>, timer: CookTimer) {
  lightHaptic();
  void suggestCookModeStep(timer.recipeId, timerStep(timer.stepIndex), currentCookModeScope()).catch(() => undefined);

  // Push recipe detail first, then cook mode
  // Stack becomes: [current] → Recipe Detail → Cook Mode
  // When leaving cook mode, user lands on Recipe Detail (with back button to previous screen)
  router.push({
    pathname: '/recipe/[id]',
    params: { id: timer.recipeId, ...(timer.planned && timer.servings !== undefined && { planned: timer.servings.toString() }) },
  });

  // Small delay to let the push complete, then push cook mode on top
  setTimeout(() => {
    router.push({
      pathname: '/cook-mode/[id]',
      params: {
        id: timer.recipeId,
        ...(timer.scaleFactor !== undefined && { scaleFactor: timer.scaleFactor.toString() }),
        ...(timer.servings !== undefined && { servings: timer.servings.toString() }),
        ...(timer.planned && { planned: '1' }),
      },
    });
  }, 100);
}

/** How long after the pill changes what it says before a tap counts: a tap meant for the last thing never does the next. */
const SETTLE_MS = 700;

/** The running timer that ends soonest and a way back to cook mode; with none left, the one that finished last, until it's put away. */
export function useCookTimerSummary() {
  const { timers, isInCookMode, removeTimer } = useTimerContext();
  const generation = useRecipeOwnerGeneration();
  const router = useRouter();
  const ordered = React.useMemo(() => orderCookTimers(timers.values()), [timers]);

  const primaryTimer = ordered[0];
  const showing = primaryTimer && !isInCookMode
    ? `${primaryTimer.recipeId}:${primaryTimer.stepIndex}:${primaryTimer.remaining === 0}` : null;
  const shown = React.useRef<{ what: string | null; since: number }>({ what: null, since: 0 });
  React.useLayoutEffect(() => {
    shown.current = { what: showing, since: shown.current.what === null ? 0 : Date.now() };
  }, [showing]);
  if (isInCookMode || !primaryTimer) return null;
  const isDone = primaryTimer.remaining === 0;
  const doneCount = ordered.filter(timer => timer.remaining === 0).length;

  return {
    primaryTimer,
    isDone,
    /** Beside a running timer: how many more have time left, and how many are done. */
    otherTimersCount: ordered.length - doneCount - (isDone ? 0 : 1),
    otherDoneCount: doneCount - (isDone ? 1 : 0),
    isUrgent: !isDone && primaryTimer.remaining <= 30 && !primaryTimer.isPaused,
    title: isDone ? cookTimerPlace(primaryTimer) : primaryTimer.recipeTitle,
    press: () => {
      if (shown.current.what !== showing || Date.now() - shown.current.since < SETTLE_MS) return;
      if (!isDone) return openCookTimer(router, primaryTimer);
      lightHaptic();
      removeTimer(primaryTimer.recipeId, primaryTimer.stepIndex);
      void cancelTimerAlert(cookTimerScope(generation, primaryTimer.recipeId), primaryTimer.stepIndex);
    },
  };
}

export function timerAccessibilityLabel({ primaryTimer, isDone, otherTimersCount, otherDoneCount, title }: NonNullable<ReturnType<typeof useCookTimerSummary>>) {
  return [
    isDone ? 'Cook timer done' : `Cook timer ${formatTime(primaryTimer.remaining)}${primaryTimer.isPaused ? ', paused' : ''}`,
    otherTimersCount > 0 ? `${otherTimersCount} more` : null,
    isDone ? null : otherDoneCount > 0 ? `${otherDoneCount} done` : null,
    title,
    isDone && otherDoneCount > 0 ? `${otherDoneCount} more done` : null,
  ].filter(Boolean).join(', ');
}
