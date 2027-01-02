import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const keyboard = vi.hoisted(() => ({
  isVisible: vi.fn(() => false),
  dismiss: vi.fn(),
}));

vi.mock('react-native', () => ({
  Keyboard: keyboard,
  Pressable: 'Pressable',
  StyleSheet: {
    absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  },
}));

import { TapOutside } from './TapOutside';

describe('TapOutside', () => {
  beforeEach(() => {
    keyboard.isVisible.mockReset().mockReturnValue(false);
    keyboard.dismiss.mockReset();
  });

  it('only puts the keyboard away when tapping outside while typing', async () => {
    keyboard.isVisible.mockReturnValue(true);
    const onPress = vi.fn();
    const r = createRoot();
    try {
      await act(async () => r.render(<TapOutside onPress={onPress} />));
      const backdrop = r.container.queryAll(n => n.props.nativeID === 'tap-outside')[0];
      expect(backdrop.props.accessible).toBe(false);
      await act(async () => backdrop.props.onPress());
      expect(keyboard.dismiss).toHaveBeenCalledOnce();
      expect(onPress).not.toHaveBeenCalled();
    } finally {
      await act(async () => r.unmount());
    }
  });

  it('closes the sheet when tapping outside with the keyboard closed', async () => {
    keyboard.isVisible.mockReturnValue(false);
    const onPress = vi.fn();
    const r = createRoot();
    try {
      await act(async () => r.render(<TapOutside onPress={onPress} />));
      const backdrop = r.container.queryAll(n => n.props.nativeID === 'tap-outside')[0];
      await act(async () => backdrop.props.onPress());
      expect(onPress).toHaveBeenCalledOnce();
      expect(keyboard.dismiss).not.toHaveBeenCalled();
    } finally {
      await act(async () => r.unmount());
    }
  });
});
