import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
const disk = vi.hoisted(() => new Map<string, string>());
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }));
vi.mock('expo-router', () => ({ usePathname: () => '/recipes' }));
vi.mock('@react-native-async-storage/async-storage', () => { const values = disk; return { default: {
  getItem: async (key: string) => values.get(key) ?? null, setItem: async (key: string, value: string) => { values.set(key, value); },
  getAllKeys: async () => [...values.keys()], multiRemove: async (keys: string[]) => keys.forEach(key => values.delete(key)),
} }; });
const restoreAlerts = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/hooks/useBackgroundTimer', () => ({ restoreTimerAlerts: restoreAlerts }));
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CookTimer } from '@/lib/cookModeTimers';
import { offlineRecipes } from '@/lib/offlineRecipes';
import { TimerProvider, useTimerContext } from './TimerContext';
const timer = (over: Partial<CookTimer> = {}): CookTimer => ({
  recipeId: 'a', recipeTitle: 'A private title', stepIndex: 0, stepText: 'A private step', sound: 'default',
  remaining: 600, total: 600, isPaused: false, endTime: Date.now() + 600_000, ...over,
});
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const savedKeys = async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith('cook_timers_'));

let shown!: ReturnType<typeof useTimerContext>;
function Probe() { shown = useTimerContext(); return null; }
async function open() {
  const root = createRoot();
  await act(async () => root.render(<TimerProvider><Probe /></TimerProvider>));
  await settle();
  return root;
}

it('clears private timers from memory and the phone, and refuses retired callbacks, after an owner change', async () => {
  await offlineRecipes.bindSubject('subject'); await offlineRecipes.verify('subject', 'a');
  const root = await open();
  try {
    const old = shown;
    await act(async () => old.setTimer(timer()));
    await settle();
    expect([...shown.timers.values()][0].recipeTitle).toBe('A private title');
    expect(await savedKeys()).toHaveLength(1);
    await act(async () => { await offlineRecipes.verify('subject', 'b'); });
    await settle();
    expect(shown.timers.size).toBe(0);
    for (const key of await savedKeys()) expect(await AsyncStorage.getItem(key)).toBe('[]');
    await act(async () => old.setTimer(timer()));
    expect(shown.timers.size).toBe(0);
  } finally { await act(async () => root.unmount()); await offlineRecipes.clear(); }
});

it('brings back running and paused timers after the app closes, from their end time', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  await offlineRecipes.bindSubject('subject'); await offlineRecipes.verify('subject', 'a');
  let root = await open();
  try {
    await act(async () => {
      shown.setTimer(timer({ stepIndex: 2, endTime: 1_600_000 }));
      shown.setTimer(timer({ stepIndex: 3, isPaused: true, remaining: 90 }));
      shown.setTimer(timer({ recipeId: 'b', recipeTitle: 'Red rice', stepIndex: 1, endTime: 1_060_000 }));
    });
    await settle();
    await act(async () => root.unmount());
    now.mockReturnValue(1_200_000);
    root = await open();
    expect(shown.timers.get('a:2')).toMatchObject({ remaining: 400, endTime: 1_600_000, stepText: 'A private step' });
    expect(shown.timers.get('a:3')).toMatchObject({ remaining: 90, isPaused: true });
    // Finished while closed: still shown as done, not forgotten.
    expect(shown.timers.get('b:1')).toMatchObject({ remaining: 0, recipeTitle: 'Red rice' });
    await act(async () => shown.removeTimer('a', 2));
    await settle();
    await act(async () => root.unmount());
    root = await open();
    expect(shown.timers.has('a:2')).toBe(false);
  } finally { await act(async () => root.unmount()); await offlineRecipes.clear(); now.mockRestore(); }
});

it('waits to know whose phone this is before reading timers', async () => {
  await offlineRecipes.bindSubject('subject'); await offlineRecipes.verify('subject', 'a');
  let root = await open();
  await act(async () => shown.setTimer(timer()));
  await settle();
  await act(async () => root.unmount());
  // The next launch: sign-in names the person first, then the phone recognizes the owner.
  vi.resetModules();
  const next = { ...await import('./TimerContext'), ...await import('@/lib/offlineRecipes') };
  function NextProbe() { shown = next.useTimerContext(); return null; }
  root = createRoot();
  await act(async () => root.render(<next.TimerProvider><NextProbe /></next.TimerProvider>));
  await settle();
  expect(shown.timers.size).toBe(0);
  await act(async () => { await next.offlineRecipes.bindSubject('subject'); });
  await settle();
  try { expect(shown.timers.has('a:0')).toBe(true); }
  finally { await act(async () => root.unmount()); await next.offlineRecipes.clear(); await offlineRecipes.clear(); }
});

it('leaves the saved timers and alerts alone when reading them fails', async () => {
  await offlineRecipes.bindSubject('subject'); await offlineRecipes.verify('subject', 'a');
  let root = await open();
  await act(async () => shown.setTimer(timer()));
  await settle();
  await act(async () => root.unmount());
  const saved = [...disk].find(([key]) => key.startsWith('cook_timers_'))!;
  const read = vi.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk busy'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  restoreAlerts.mockClear();
  root = await open();
  try {
    expect(warn).toHaveBeenCalled();
    expect(restoreAlerts).not.toHaveBeenCalled();
    expect(disk.get(saved[0])).toBe(saved[1]);
  } finally { read.mockRestore(); warn.mockRestore(); await act(async () => root.unmount()); await offlineRecipes.clear(); }
});

it('writes only when a timer starts, pauses or stops', async () => {
  await offlineRecipes.bindSubject('subject'); await offlineRecipes.verify('subject', 'a');
  vi.useFakeTimers();
  const write = vi.spyOn(AsyncStorage, 'setItem');
  const root = await open();
  try {
    expect(write).not.toHaveBeenCalled();
    await act(async () => shown.setTimer(timer()));
    await settle();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await settle();
    expect(shown.timers.get('a:0')!.remaining).toBe(570);
    expect(write).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); write.mockRestore(); await act(async () => root.unmount()); await offlineRecipes.clear(); }
});
