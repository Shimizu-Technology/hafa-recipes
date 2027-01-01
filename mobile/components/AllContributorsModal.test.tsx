import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Modal: 'Modal',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: (s: unknown) => s },
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 59, bottom: 34 }),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', () => ({
  Text: 'Text',
  TextInput: 'TextInput',
  useColors: () => ({ background: '#fff', backgroundSecondary: '#f5f5f5', border: '#ddd', text: '#111', textMuted: '#666', tint: '#5B3827', actionText: '#873B16' }),
}));
vi.mock('@/hooks/useRecipes', () => ({
  useAllContributors: () => ({ data: [{ user_id: 'c1', contributor_id: 'c1', display_name: 'Cook One', recipe_count: 3 }], isLoading: false }),
}));

import AllContributorsModal from './AllContributorsModal';

const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

describe('AllContributorsModal layout', () => {
  it('omits top safe-area inset on the bottom sheet and gives Close a 44pt target', async () => {
    const r = createRoot();
    try {
      await act(async () => r.render(<AllContributorsModal visible onClose={vi.fn()} onSelectContributor={vi.fn()} />));
      const sheet = r.container.queryAll(n => n.type === 'View' && flat(n.props.style).maxHeight === '80%')[0];
      expect(Number(flat(sheet.props.style).paddingTop ?? 0)).toBeLessThan(30);
      const closeBtn = r.container.queryAll(n => n.props.accessibilityLabel === 'Close contributors')[0];
      expect(Number(flat(closeBtn.props.style).minWidth ?? 0)).toBeGreaterThanOrEqual(44);
      expect(Number(flat(closeBtn.props.style).minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    } finally {
      await act(async () => r.unmount());
    }
  });
});
