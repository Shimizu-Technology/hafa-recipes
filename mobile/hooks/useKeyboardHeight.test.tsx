import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ on: new Map<string, (event: any) => void>(), open: null as null | { screenY: number; height: number; width: number } }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, Dimensions: { get: () => ({ height: 800, width: 400 }) },
  Keyboard: {
    isVisible: () => !!m.open, metrics: () => m.open, scheduleLayoutAnimation: vi.fn(),
    addListener: (name: string, listener: (event: any) => void) => { m.on.set(name, listener); return { remove: () => m.on.delete(name) }; },
  },
}));
import { useKeyboardHeight } from './useKeyboardHeight';

it('is the part of the window the keyboard covers, from the first frame until it has gone', async () => {
  let seen = -1;
  const Sheet = ({ isOpen }: { isOpen: boolean }) => { seen = useKeyboardHeight(isOpen); return null; };
  const to = (screenY: number, height = 336, width = 400) => act(async () => m.on.get('keyboardWillChangeFrame')!({ endCoordinates: { screenY, height, width }, duration: 250 }));
  m.open = { screenY: 500, height: 300, width: 400 };
  const r = createRoot();
  await act(async () => r.render(<Sheet isOpen />));
  expect(seen).toBe(300);
  await to(464); expect(seen).toBe(336);
  // Sliding away, it keeps its height.
  await to(800); expect(seen).toBe(0);
  // Floating on an iPad it covers no edge, wherever it is, and it says nothing at all on the way there.
  await to(464); await to(200, 260, 320); expect(seen).toBe(0);
  await to(464); await to(540, 260, 320); expect(seen).toBe(0);
  await to(464); await to(0, 0, 0); expect(seen).toBe(0);
  await to(464);
  await act(async () => m.on.get('keyboardWillHide')!({}));
  expect(seen).toBe(0);
  await to(464);
  // A closed sheet doesn't follow the keyboard of the page behind it.
  await act(async () => r.render(<Sheet isOpen={false} />));
  expect([seen, m.on.size]).toEqual([0, 0]);
  await act(async () => r.render(<Sheet isOpen />));
  expect(seen).toBe(300);
  await act(async () => r.unmount());
  expect(m.on.size).toBe(0);
});
