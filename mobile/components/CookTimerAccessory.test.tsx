import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ timers: new Map(), isInCookMode: false, remove: vi.fn(), cancel: vi.fn(async () => undefined), push: vi.fn() }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: m.push }) }));
vi.mock('@/contexts/TimerContext', () => ({ useTimerContext: () => ({ timers: m.timers, isInCookMode: m.isInCookMode, removeTimer: m.remove }) }));
vi.mock('@/hooks/useBackgroundTimer', () => ({ cookTimerScope: (generation: string, id: string) => `${generation}:${id}`, cancelTimerAlert: m.cancel }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => 'me' }));
vi.mock('@/lib/cookModeProgress', () => ({ currentCookModeScope: () => 'me', suggestCookModeStep: async () => undefined }));
vi.mock('@/utils/haptics', () => ({ lightHaptic: vi.fn() }));
import { timerAccessibilityLabel, useCookTimerSummary } from './CookTimerAccessory';

const timer = (recipeId: string, stepIndex: number, remaining: number) =>
  ({ recipeId, recipeTitle: recipeId, stepIndex, remaining, total: 60, isPaused: false, endTime: stepIndex });
let summary: ReturnType<typeof useCookTimerSummary>;
function Probe() { summary = useCookTimerSummary(); return null; }
const root = { current: createRoot() };
const show = async (...timers: ReturnType<typeof timer>[]) => {
  m.timers = new Map(timers.map((t) => [`${t.recipeId}:${t.stepIndex}`, t]));
  await act(async () => root.current.render(<Probe />));
  return summary!;
};
beforeEach(() => { vi.useFakeTimers(); root.current = createRoot(); m.isInCookMode = false; [m.remove, m.cancel, m.push].forEach((fn) => fn.mockClear()); });
afterEach(async () => { await act(async () => root.current.unmount()); vi.useRealTimers(); });

it('shows the running timer, and says how many are done beside it', async () => {
  const shown = await show(timer('Kelaguen', 0, 0), timer('Kadun Pika', 1, 90), timer('Soup', 2, 300));
  expect(shown).toMatchObject({ isDone: false, title: 'Kadun Pika', otherTimersCount: 1, otherDoneCount: 1 });
  expect(timerAccessibilityLabel(shown)).toBe('Cook timer 1:30, 1 more, 1 done, Kadun Pika');
  shown.press();
  expect(m.push).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 'Kadun Pika' } }));
  expect(m.remove).not.toHaveBeenCalled();
});

it('keeps saying Done, with its step and recipe, until it is tapped away', async () => {
  const shown = await show(timer('Kelaguen', 0, 0), timer('Soup', 2, 0));
  expect(shown).toMatchObject({ isDone: true, isUrgent: false, title: 'Step 3, Soup', otherTimersCount: 0, otherDoneCount: 1 });
  expect(timerAccessibilityLabel(shown)).toBe('Cook timer done, Step 3, Soup, 1 more done');
  shown.press();
  expect(m.remove).toHaveBeenCalledWith('Soup', 2);
  expect(m.cancel).toHaveBeenCalledWith('me:Soup', 2);
  expect(m.push).not.toHaveBeenCalled();
});

it('leaves cook mode to its own row', async () => {
  m.isInCookMode = true;
  expect(await show(timer('Soup', 2, 0))).toBeNull();
});
