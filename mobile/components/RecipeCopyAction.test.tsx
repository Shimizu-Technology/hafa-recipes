import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const setStringAsync = vi.hoisted(() => vi.fn());
const hapticSuccess = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());

vi.mock('react-native', () => ({
  TouchableOpacity: 'TouchableOpacity',
  StyleSheet: { create: (styles: any) => styles },
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', () => ({
  Text: 'Text',
  useColors: () => ({ actionText: '#166456' }),
}));
vi.mock('expo-clipboard', () => ({ setStringAsync }));
vi.mock('@/utils/haptics', () => ({ haptics: { success: hapticSuccess } }));
vi.mock('@/lib/toast', () => ({ showToast }));

import { RecipeCopyAction } from './RecipeCopyAction';

beforeEach(() => {
  setStringAsync.mockReset().mockResolvedValue(true);
  hapticSuccess.mockReset();
  showToast.mockReset();
});

describe('RecipeCopyAction', () => {
  it('calls the clipboard with the formatted text when pressed', async () => {
    const root = createRoot();
    try {
      await act(async () =>
        root.render(
          <RecipeCopyAction
            label="Copy ingredients"
            text={'2 cups flour\nsalt'}
            copiedMessage="Ingredients copied"
          />,
        ),
      );

      const button = root.container.queryAll((node) => node.type === 'TouchableOpacity');
      expect(button).toHaveLength(1);
      expect(button[0].props.accessibilityLabel).toBe('Copy ingredients');

      await act(async () => {
        button[0].props.onPress();
        await Promise.resolve();
      });

      expect(setStringAsync).toHaveBeenCalledWith('2 cups flour\nsalt');
      expect(hapticSuccess).toHaveBeenCalledTimes(1);
      expect(showToast).toHaveBeenCalledWith({ message: 'Ingredients copied', tone: 'success' });
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('hides the action when the list is empty', async () => {
    const root = createRoot();
    try {
      await act(async () =>
        root.render(
          <RecipeCopyAction
            label="Copy steps"
            text=""
            copiedMessage="Steps copied"
          />,
        ),
      );

      expect(root.container.queryAll((node) => node.type === 'TouchableOpacity')).toHaveLength(0);
      expect(setStringAsync).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
