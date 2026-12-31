import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ focused: true }));
vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => m.focused }));
vi.mock('@/contexts/CookTimerRunning', () => ({ useCookTimerRunning: () => false }));

import { useScreenDockHeight } from '@/lib/bottomOverlay';
import { useScreenBar } from './useScreenBar';

let bar: ReturnType<typeof useScreenBar>, dock = -1;
function Screen({ shown }: { shown?: boolean }) { bar = useScreenBar(shown); return null; }
function Overlay() { dock = useScreenDockHeight('window'); return null; }
beforeEach(() => { m.focused = true; });

it('lifts what floats by the bar only while its screen and its bar show', async () => {
  const root = createRoot();
  const show = (shown?: boolean) => act(async () => root.render(<><Screen shown={shown} /><Overlay /></>));
  await show();
  expect(dock).toBe(0);
  await act(async () => bar.onLayout({ nativeEvent: { layout: { height: 120.4 } } } as any));
  expect([bar.height, dock]).toEqual([120, 120]);
  await show(false);
  expect([bar.height, dock]).toEqual([0, 0]);
  await show();
  expect(dock).toBe(120);
  m.focused = false;
  await show();
  expect(dock).toBe(0);
  m.focused = true;
  await show();
  await act(async () => root.unmount());
});
