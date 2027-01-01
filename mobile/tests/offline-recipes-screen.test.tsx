import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const rowsMock = vi.hoisted(() => ({
  rows: [] as any[],
}));

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios' },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (s: unknown) => s },
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('expo-router', () => ({ Stack: { Screen: () => null }, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: 'u1' }) }));
vi.mock('@/hooks/useOfflineLease', () => ({ useOfflineLease: () => ({ owner: 'owner-1', generation: 1, epoch: 1 }) }));
vi.mock('@/lib/offlineRecipes', () => ({
  offlineRecipes: {
    list: vi.fn(async () => rowsMock.rows),
    remove: vi.fn(async () => undefined),
  },
}));
vi.mock('@/components/Themed', () => ({
  Button: 'Button',
  Text: 'Text',
  useColors: () => ({ groupedBackground: '#f6f0ea', backgroundElevated: '#fff', text: '#111', textSecondary: '#555' }),
}));

import { Alert } from 'react-native';
import { offlineRecipes } from '@/lib/offlineRecipes';
import OfflineRecipesScreen from '../app/offline-recipes';

describe('OfflineRecipesScreen sections and actions', () => {
  it('groups kept recipes separately from recently opened ones and keeps the remove label short', async () => {
    rowsMock.rows = [
      { recipe: { id: 'kept-1', extracted: { title: 'Chicken Kelaguen' } }, pinned: true, savedAt: Date.now() },
      { recipe: { id: 'recent-1', extracted: { title: 'Grandma’s Extra Long Sunday Fiesta Red Rice' } }, pinned: false, savedAt: Date.now() },
    ];
    const r = createRoot();
    try {
      await act(async () => r.render(<OfflineRecipesScreen />));
      const headers = r.container.queryAll(n => n.type === 'Text' && n.props.accessibilityRole === 'header').map(n => n.props.children);
      expect(headers).toEqual(['Kept offline', 'Recently opened']);

      const removeButtons = r.container.queryAll(n => n.type === 'Button');
      expect(removeButtons).toHaveLength(2);
      expect(removeButtons[1].props.title).toBe('Remove offline copy');
      expect(removeButtons[1].props.size).toBe('sm');
      expect(removeButtons[1].props.accessibilityLabel).toBe('Remove offline copy of Grandma’s Extra Long Sunday Fiesta Red Rice');
    } finally {
      await act(async () => r.unmount());
    }
  });

  it('removes one offline copy and shows what’s left, or says why it couldn’t', async () => {
    const kept = { recipe: { id: 'kept-1', extracted: { title: 'Chicken Kelaguen' } }, pinned: true, savedAt: Date.now() };
    rowsMock.rows = [kept, { ...kept, recipe: { id: 'kept-2', extracted: { title: 'Red Rice' } } }];
    const r = createRoot();
    const remove = (title: string) => act(async () => r.container.queryAll(n => n.props.accessibilityLabel === `Remove offline copy of ${title}`)[0].props.onPress());
    const shown = () => r.container.queryAll(n => n.type === 'Button').length;
    try {
      await act(async () => r.render(<OfflineRecipesScreen />));
      vi.mocked(offlineRecipes.remove).mockRejectedValueOnce(new Error('The phone is full.'));
      await remove('Red Rice');
      expect(Alert.alert).toHaveBeenCalledWith('Couldn’t remove the offline copy', 'The phone is full.');
      expect(shown()).toBe(2);
      rowsMock.rows = [kept];
      await remove('Red Rice');
      expect(offlineRecipes.remove).toHaveBeenLastCalledWith(expect.objectContaining({ owner: 'owner-1' }), 'kept-2');
      expect(shown()).toBe(1);
    } finally { await act(async () => r.unmount()); }
  });
});
