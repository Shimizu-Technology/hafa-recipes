import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const permissions = vi.hoisted(() => vi.fn());
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('expo-notifications', () => ({ setNotificationHandler: vi.fn(), getPermissionsAsync: permissions, AndroidNotificationPriority: {}, SchedulableTriggerInputTypes: {} }));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove: vi.fn() }) }, Platform: { OS: 'ios' } }));
vi.mock('@/hooks/useTimerSound', () => ({ getTimerSoundFile: vi.fn() }));
vi.stubGlobal('__DEV__', false);
import { useBackgroundTimer } from '@/hooks/useBackgroundTimer';

it.each([['undetermined', false, null], ['denied', false, false], ['granted', true, true]])('before any timer, %s alerts read as %s → %s', async (status, granted, expected) => {
  permissions.mockResolvedValue({ status, granted });
  let hasPermission: boolean | null | undefined;
  const Probe = () => { ({ hasPermission } = useBackgroundTimer('scope', 'recipe')); return null; };
  const root = createRoot();
  await act(async () => root.render(<Probe />));
  expect(hasPermission).toBe(expected);
  await act(async () => root.unmount());
});
