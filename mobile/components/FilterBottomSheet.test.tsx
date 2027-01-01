import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const dims = vi.hoisted(() => ({ width: 390, fontScale: 1 }));
vi.mock('react-native', () => ({ Modal: 'Modal', Pressable: 'Pressable', TouchableOpacity: 'TouchableOpacity', ScrollView: 'ScrollView', View: 'View', useWindowDimensions: () => dims, StyleSheet: { create: (s: unknown) => s } }));
vi.mock('./Animated', () => ({ ScalePressable: 'TouchableOpacity' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', () => ({ Text: 'Text', View: 'View', PINNED_TEXT_SCALE: 1.6, useColors: () => ({}) }));
import FilterBottomSheet, { type FilterState } from './FilterBottomSheet';

const initial: FilterState = { sourceFilter: 'all', timeFilter: 'all', selectedTags: [], ownershipFilter: 'all' };
function control(r: ReturnType<typeof createRoot>, label: string) {
  return r.container.queryAll(n => n.type === 'TouchableOpacity' && n.children.some(c => typeof c !== 'string' && c.type === 'Text' && (Array.isArray(c.props.children) ? c.props.children.join('') : c.props.children) === label))[0];
}
function selected(r: ReturnType<typeof createRoot>, label: string) { return control(r, label).props.accessibilityState?.selected; }
async function mount(applied = initial) {
  const r = createRoot(); const onApply = vi.fn(); const onClose = vi.fn();
  async function render(visible = true, filters = applied) { await act(async () => r.render(<FilterBottomSheet visible={visible} onApply={onApply} onClose={onClose} initialFilters={filters} showOwnershipFilter popularTags={[{ tag: 'Guam', count: 3 }]} />)); }
  await render(); return { r, render, onApply, onClose, async close() { await act(async () => r.unmount()); } };
}
describe('filter draft contract', () => {
  it('stages ownership together with the other filters until Apply', async () => {
    const h = await mount();
    await act(async () => control(h.r, 'Saved').props.onPress());
    expect(selected(h.r, 'Saved')).toBe(true); expect(h.onApply).not.toHaveBeenCalled();
    await act(async () => control(h.r, 'Apply (1)').props.onPress());
    expect(h.onApply).toHaveBeenCalledWith(expect.objectContaining({ ownershipFilter: 'saved' }));
    expect(h.onClose).toHaveBeenCalledOnce(); await h.close();
  });
  it('discards a closed draft and snapshots the applied state on reopening', async () => {
    const h = await mount(); await act(async () => control(h.r, 'My Recipes').props.onPress());
    await h.render(false); await h.render(true);
    expect(selected(h.r, 'All')).toBe(true); expect(h.onApply).not.toHaveBeenCalled(); await h.close();
  });
  it('does not erase the draft when the parent refetches while it is open', async () => {
    const h = await mount(); await act(async () => control(h.r, 'Saved').props.onPress());
    await h.render(true, { ...initial, selectedTags: [] });
    expect(selected(h.r, 'Saved')).toBe(true); await h.close();
  });
  it('Clear All resets ownership, source, time, tags, sort, hidden-own and meal choices on Apply', async () => {
    const h = await mount({ sourceFilter: 'youtube', timeFilter: 'quick', selectedTags: ['Guam'], ownershipFilter: 'saved', sortOrder: 'popular', hideMyRecipes: true, mealTypeFilter: 'dinner' });
    await act(async () => control(h.r, 'Clear All').props.onPress());
    expect(h.onApply).not.toHaveBeenCalled();
    await act(async () => control(h.r, 'Apply').props.onPress());
    expect(h.onApply).toHaveBeenCalledWith({ ...initial, sortOrder: 'recent', hideMyRecipes: false, mealTypeFilter: 'all' });
    await h.close();
  });

  it('displays chamoru as CHamoru while keeping the stored tag value for selection and apply', async () => {
    const r = createRoot(); const onApply = vi.fn(); const onClose = vi.fn();
    const tags = [
      ...Array.from({ length: 10 }, (_, i) => ({ tag: `tag-${i + 1}`, count: 2 })),
      { tag: 'gluten free option', count: 1 },
      { tag: 'chamoru', count: 4 },
    ];
    await act(async () => r.render(<FilterBottomSheet visible onApply={onApply} onClose={onClose} initialFilters={initial} popularTags={tags} />));
    try {
      const chamoruChip = control(r, 'CHamoru (4)');
      expect(chamoruChip).toBeDefined();
      expect(chamoruChip.props.accessibilityLabel).toBe('CHamoru');
      const gfChip = control(r, 'Gluten free option (1)');
      expect(gfChip).toBeDefined();
      await act(async () => chamoruChip.props.onPress());
      await act(async () => gfChip.props.onPress());
      await act(async () => control(r, 'Apply (2)').props.onPress());
      expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ selectedTags: ['chamoru', 'gluten free option'] }));
    } finally { await act(async () => r.unmount()); }
  });

  it('stacks the footer buttons with horizontal padding at the largest text size so Clear All does not break mid-word', async () => {
    dims.fontScale = 3;
    const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
    const h = await mount();
    try {
      const clearBtn = control(h.r, 'Clear All');
      const applyBtn = control(h.r, 'Apply');
      expect(Number(flat(clearBtn.props.style).paddingHorizontal ?? 0)).toBeGreaterThanOrEqual(16);
      expect(Number(flat(clearBtn.props.style).minHeight ?? 0)).toBeGreaterThanOrEqual(44);
      expect(Number(flat(applyBtn.props.style).paddingHorizontal ?? 0)).toBeGreaterThanOrEqual(16);
      const footer = h.r.container.queryAll(n => n.type === 'View' && n.children.includes(clearBtn) && n.children.includes(applyBtn))[0];
      expect(flat(footer.props.style).flexDirection).toBe('column');
    } finally { dims.fontScale = 1; await h.close(); }
  });
});
