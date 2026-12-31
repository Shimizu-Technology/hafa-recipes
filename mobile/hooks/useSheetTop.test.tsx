import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ OS: 'ios' }));
vi.mock('react-native', () => ({ Platform: phone }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 59, bottom: 34 }) }));
import { useSheetTop } from './useSheetTop';

it.each([['ios', 0], ['android', 59]])('leaves no second status-bar band above a sheet (%s)', async (os, room) => {
  phone.OS = os;
  let seen = -1;
  const Sheet = () => { seen = useSheetTop(); return null; };
  const r = createRoot();
  await act(async () => r.render(<Sheet />));
  expect(seen).toBe(room);
  await act(async () => r.unmount());
});
