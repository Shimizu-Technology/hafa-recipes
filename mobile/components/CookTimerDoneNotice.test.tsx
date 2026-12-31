import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ timers: new Map(), isInCookMode: false, scheduled: false, owner: 'me', toast: vi.fn((_: any) => 7), hide: vi.fn(), vibrate: vi.fn(), open: vi.fn() }));
vi.mock('react-native', () => ({ Vibration: { vibrate: m.vibrate } }));
vi.mock('expo-router', () => ({ useRouter: () => 'router' }));
vi.mock('@/components/CookTimerAccessory', () => ({ openCookTimer: m.open }));
vi.mock('@/contexts/TimerContext', () => ({ useTimerContext: () => ({ timers: m.timers, isInCookMode: m.isInCookMode }) }));
vi.mock('@/hooks/useBackgroundTimer', () => ({ cookTimerScope: (generation: string, id: string) => `${generation}:${id}`, hasScheduledAlert: () => m.scheduled }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => m.owner }));
vi.mock('@/lib/toast', () => ({ showToast: m.toast, hideToast: m.hide }));
vi.mock('@/lib/recipeQueryScope', () => ({ recipeScope: () => m.owner }));
vi.mock('@/utils/haptics', () => ({ heavyHaptic: vi.fn() }));
import { CookTimerDoneNotice } from './CookTimerDoneNotice';

const timer = (remaining: number, stepIndex = 0) => ({ remaining, stepIndex, total: 60, isPaused: false, endTime: 1000, recipeId: 'r', recipeTitle: 'Chicken Kelaguen' });
async function finish(count = 1, then?: () => void) {
  const root = createRoot();
  const steps = [...Array(count).keys()];
  m.timers = new Map(steps.map((step) => [`r:${step}`, timer(1, step)]));
  await act(async () => root.render(<CookTimerDoneNotice />));
  expect(m.toast).not.toHaveBeenCalled();
  m.timers = new Map(steps.map((step) => [`r:${step}`, timer(0, step)]));
  await act(async () => root.render(<CookTimerDoneNotice />));
  if (then) { then(); await act(async () => root.render(<CookTimerDoneNotice />)); }
  const hidden = m.hide.mock.calls.length;
  await act(async () => root.unmount());
  return hidden;
}
beforeEach(() => { m.isInCookMode = false; m.scheduled = false; m.owner = 'me'; [m.toast, m.hide, m.vibrate, m.open].forEach((fn) => fn.mockClear()); });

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

it('stays while nothing changes', async () => {
  expect(await finish(1, () => {})).toBe(0);
});

it.each(['another account', 'cook mode'])('goes away on %s', async (where) => {
  const hidden = await finish(1, () => { if (where === 'cook mode') m.isInCookMode = true; else m.owner = 'you'; });
  expect(hidden).toBe(1);
  expect(m.hide).toHaveBeenCalledWith(7);
});

it("does not open one account's recipe in another", async () => {
  await finish();
  m.owner = 'you';
  m.toast.mock.calls[0][0].onAction();
  expect(m.open).not.toHaveBeenCalled();
});
