import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const metrics = vi.hoisted(() => ({ width: 393, fontScale: 1 }));
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }));
vi.mock('react-native', () => ({ View: 'View', Pressable: 'Pressable', useWindowDimensions: () => metrics, StyleSheet: { create: (v: any) => v } }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', async () => ({ TextScaleContext: (await import('react')).createContext(1), Text: 'Text', Button: 'Button', useColors: () => ({ text: '#000', surface2: '#eee' }) }));
vi.mock('@/components/RecipeThumbnail', () => ({ RecipeThumbnail: 'RecipeThumbnail' }));
import { TextScaleContext } from '@/components/Themed';
import { CollectionGrid } from './CollectionGrid';
it.each([1, 1.4])('keeps long collection names and creation/open actions distinct at text scale %s', async fontScale => {
  metrics.fontScale = fontScale;
  const root = createRoot(); const open = vi.fn(); const create = vi.fn();
  const collection = { id: 'weeknights', name: 'Quick Dinners and Leftovers for Busy School Nights', recipe_count: 24, preview_thumbnails: [], emoji: null, created_at: '2026-11-02T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' };
  try {
    await act(async () => root.render(<CollectionGrid collections={[collection]} onOpen={open} onCreate={create} />));
    expect(root.container.queryAll(n => n.type === 'Text' && n.props.children === collection.name)[0].props.numberOfLines).toBe(fontScale >= 1.3 ? 4 : 2);
    const buttons = root.container.queryAll(n => n.type === 'Pressable');
    expect(buttons.map(n => n.props.accessibilityLabel)).toEqual(['New collection', `${collection.name}, 24 recipes`]);
    await act(async () => buttons[1].props.onPress());
    expect(open).toHaveBeenCalledWith(collection);
    await act(async () => buttons[0].props.onPress());
    expect(create).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); metrics.fontScale = 1; }
});

it('says what a collection is for until there is one', async () => {
  const root = createRoot(); const create = vi.fn();
  try {
    await act(async () => root.render(<CollectionGrid collections={[]} onOpen={vi.fn()} onCreate={create} />));
    expect(root.container.queryAll(n => n.type === 'EmptyState')[0].props).toMatchObject({ drawing: 'collections', title: 'Keep family recipes together' });
    expect(root.container.queryAll(n => n.type === 'Pressable')).toHaveLength(0);
    await act(async () => root.container.queryAll(n => n.type === 'Button')[0].props.onPress());
    expect(create).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it.each([[1, 1.3, 136, false], [1.2, 1, 136, false], [1.2, 1.3, 288, true], [1.3, 1, 288, true]])('uses one column and a New collection row when phone size %s and app size %s are too big for two', async (phone, app, width, row) => {
  Object.assign(metrics, { width: 320, fontScale: phone });
  const root = createRoot();
  try {
    await act(async () => root.render(<TextScaleContext.Provider value={app}><CollectionGrid collections={[{ id: 'a', name: 'Fiesta', recipe_count: 0 } as any]} onOpen={vi.fn()} onCreate={vi.fn()} /></TextScaleContext.Provider>));
    const [newTile, collectionTile] = root.container.queryAll(n => n.type === 'Pressable');
    const newStyle = Object.assign({}, ...newTile.props.style({ pressed: false }));
    const collectionStyle = Object.assign({}, ...collectionTile.props.style({ pressed: false }));
    expect(newStyle.width).toBe(width);
    expect(collectionStyle.width).toBe(width);
    expect(newStyle.flexDirection).toBe(row ? 'row' : undefined);
  } finally { await act(async () => root.unmount()); Object.assign(metrics, { width: 393, fontScale: 1 }); }
});
