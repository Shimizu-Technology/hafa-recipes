import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ timers: new Map(), isInCookMode: false, scheduled: false, toast: vi.fn(), vibrate: vi.fn(), open: vi.fn() }));
vi.mock('react-native', () => ({ Vibration: { vibrate: m.vibrate } }));
vi.mock('expo-router', () => ({ useRouter: () => 'router' }));
vi.mock('@/components/CookTimerAccessory', () => ({ openCookTimer: m.open }));
vi.mock('@/contexts/TimerContext', () => ({ useTimerContext: () => ({ timers: m.timers, isInCookMode: m.isInCookMode }) }));
vi.mock('@/hooks/useBackgroundTimer', () => ({ cookTimerScope: (generation: string, id: string) => `${generation}:${id}`, hasScheduledAlert: () => m.scheduled }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => 'me' }));
vi.mock('@/lib/toast', () => ({ showToast: m.toast }));
vi.mock('@/utils/haptics', () => ({ heavyHaptic: vi.fn() }));
import { CookTimerDoneNotice } from './CookTimerDoneNotice';

const timer = (remaining: number, stepIndex = 0) => ({ remaining, stepIndex, total: 60, isPaused: false, endTime: 1000, recipeId: 'r', recipeTitle: 'Chicken Kelaguen' });
async function finish(count = 1) {
  const root = createRoot();
  const steps = [...Array(count).keys()];
  m.timers = new Map(steps.map((step) => [`r:${step}`, timer(1, step)]));
  await act(async () => root.render(<CookTimerDoneNotice />));
  expect(m.toast).not.toHaveBeenCalled();
  m.timers = new Map(steps.map((step) => [`r:${step}`, timer(0, step)]));
  await act(async () => root.render(<CookTimerDoneNotice />));
  await act(async () => root.unmount());
}
beforeEach(() => { m.isInCookMode = false; m.scheduled = false; [m.toast, m.vibrate, m.open].forEach((fn) => fn.mockClear()); });

it('says a timer is done, and opens its step, when the phone holds no alert', async () => {
  await finish();
  expect(m.vibrate).toHaveBeenCalledOnce();
  const toast = m.toast.mock.calls[0][0];
  expect(toast.message).toBe('Timer done: step 1, Chicken Kelaguen');
  toast.onAction();
  expect(m.open).toHaveBeenCalledWith('router', expect.objectContaining({ recipeId: 'r', stepIndex: 0 }));
});

it('counts timers that end together', async () => {
  await finish(2);
  expect(m.toast.mock.calls.map(([toast]) => toast.message)).toEqual(['2 timers done']);
});

it.each(['cook mode', 'a scheduled alert'])('leaves it to %s', async (who) => {
  if (who === 'cook mode') m.isInCookMode = true; else m.scheduled = true;
  await finish();
  expect(m.toast).not.toHaveBeenCalled();
  expect(m.vibrate).not.toHaveBeenCalled();
});
