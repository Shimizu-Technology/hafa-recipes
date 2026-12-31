import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const app = vi.hoisted(() => ({ change: (_state: string) => {}, remove: vi.fn() }));
vi.mock('react-native', () => ({ AppState: { addEventListener: (_: string, listener: (state: string) => void) => { app.change = listener; return { remove: app.remove }; } } }));
import { useToday } from './useToday';

beforeEach(() => { vi.useFakeTimers({ now: new Date(2027, 0, 3, 23, 30) }); });
afterEach(() => { vi.useRealTimers(); });

it('moves on at midnight, and when the app comes back on another day', async () => {
  let shown = new Date(0);
  const Probe = () => { shown = useToday(); return null; };
  const root = createRoot();
  await act(async () => root.render(<Probe />));
  const sunday = shown;
  await act(async () => app.change('active'));
  expect(shown).toBe(sunday); // Same day: nothing redraws.
  await act(async () => { vi.advanceTimersByTime(31 * 60 * 1000); });
  expect(shown.getDate()).toBe(4);
  vi.setSystemTime(new Date(2027, 0, 6, 8));
  await act(async () => app.change('active'));
  expect(shown.getDate()).toBe(6);
  await act(async () => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
});
