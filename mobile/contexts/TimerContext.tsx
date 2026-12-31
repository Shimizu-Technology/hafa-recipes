/**
 * Every cook timer in the app, in every recipe.
 *
 * This is the one place timers live: cook mode reads and changes them here, the floating pill shows
 * them elsewhere, and they are saved by end time so closing the app doesn't lose them.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { usePathname } from 'expo-router';

import { CookTimerRunningContext } from '@/contexts/CookTimerRunning';
import { restoreTimerAlerts } from '@/hooks/useBackgroundTimer';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { cookTimerKey, dropStaleTimers, serializeCookTimers, syncTimersToClock, type CookTimer, type CookTimers } from '@/lib/cookModeTimers';
import { canStoreCookTimers, readCookTimers, writeCookTimers } from '@/lib/cookTimerStorage';
import { recipeScope } from '@/lib/recipeQueryScope';

interface TimerContextValue {
  /** Running, paused and just-finished timers. */
  timers: CookTimers;
  /** Whether we're currently in cook mode. */
  isInCookMode: boolean;
  /** Start or change the timer for one step of one recipe. */
  setTimer: (timer: CookTimer) => void;
  removeTimer: (recipeId: string, stepIndex: number) => void;
  /** Whether any timer still has time on it. */
  hasActiveTimers: boolean;
}

const TimerContext = createContext<TimerContextValue | null>(null);
export { useCookTimerRunning } from '@/contexts/CookTimerRunning';

export function useTimerContext() {
  const context = useContext(TimerContext);
  if (!context) {
    throw new Error('useTimerContext must be used within TimerProvider');
  }
  return context;
}

export function TimerProvider({ children }: { children: React.ReactNode }) {
  const generation = useRecipeOwnerGeneration();
  const [contentGeneration, setContentGeneration] = useState(generation);
  const [timers, setTimers] = useState<CookTimers>(new Map());
  // The generation whose saved timers have been read. Nothing is saved before that.
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
  // Steps changed while the saved timers were still being read; the change wins over the saved copy.
  const touched = useRef(new Set<string>());
  const lastSaved = useRef<string | null>(null);

  if (contentGeneration !== generation) {
    setContentGeneration(generation); setTimers(new Map()); setRestoredFor(null);
  }
  const pathname = usePathname();
  const isInCookMode = pathname?.startsWith('/cook-mode') ?? false;
  const active = [...timers.values()].filter(timer => timer.remaining > 0);
  const hasActiveTimers = active.length > 0;
  const isCounting = active.some(timer => !timer.isPaused);

  // Bring back timers from before the app closed, then match each one to the alert the phone still holds.
  useEffect(() => {
    touched.current.clear();
    if (!canStoreCookTimers()) return;
    let cancelled = false;
    void (async () => {
      let saved: CookTimers;
      // A failed read says nothing about the timers, so leave the saved copy and the alerts alone.
      try { saved = await readCookTimers(generation); }
      catch (error) { console.warn('Failed to restore cook timers:', error); return; }
      if (cancelled || generation !== recipeScope()) return;
      lastSaved.current = serializeCookTimers(saved);
      await restoreTimerAlerts([...saved.values()], generation,
        (recipeId, stepIndex) => touched.current.has(cookTimerKey(recipeId, stepIndex)));
      if (cancelled || generation !== recipeScope()) return;
      setTimers(current => {
        const next = new Map(saved);
        for (const key of touched.current) next.delete(key);
        current.forEach((timer, key) => next.set(key, timer));
        return syncTimersToClock(next, Date.now());
      });
      setRestoredFor(generation);
    })();
    return () => { cancelled = true; };
  }, [generation]);

  const saved = useMemo(() => serializeCookTimers(timers), [timers]);
  useEffect(() => {
    // `saved` changes when a timer starts, pauses or stops, not on every tick.
    if (restoredFor !== generation || saved === lastSaved.current) return;
    lastSaved.current = saved;
    writeCookTimers(saved, generation).catch(error => console.warn('Failed to save cook timers:', error));
  }, [saved, restoredFor, generation]);

  // The clock runs from each timer's end time, so a slow or suspended app catches up.
  useEffect(() => {
    if (!isCounting) return;
    const interval = setInterval(() => setTimers(current => syncTimersToClock(current, Date.now())), 1000);
    return () => clearInterval(interval);
  }, [isCounting]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setTimers(current => dropStaleTimers(syncTimersToClock(current, Date.now()), Date.now()));
    });
    return () => subscription.remove();
  }, []);

  const setTimer = useCallback((timer: CookTimer) => {
    if (generation !== recipeScope()) return;
    const key = cookTimerKey(timer.recipeId, timer.stepIndex);
    touched.current.add(key);
    setTimers(current => generation === recipeScope() ? new Map(current).set(key, timer) : current);
  }, [generation]);

  const removeTimer = useCallback((recipeId: string, stepIndex: number) => {
    if (generation !== recipeScope()) return;
    const key = cookTimerKey(recipeId, stepIndex);
    touched.current.add(key);
    setTimers(current => {
      if (generation !== recipeScope() || !current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }, [generation]);

  const value = useMemo(() => ({ timers, isInCookMode, setTimer, removeTimer, hasActiveTimers }),
    [timers, isInCookMode, setTimer, removeTimer, hasActiveTimers]);

  return (
    <TimerContext.Provider value={value}>
      <CookTimerRunningContext.Provider value={hasActiveTimers && !isInCookMode}>
        {children}
      </CookTimerRunningContext.Provider>
    </TimerContext.Provider>
  );
}
