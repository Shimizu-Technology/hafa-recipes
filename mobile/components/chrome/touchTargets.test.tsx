import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', () => ({
  Pressable: 'Pressable', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', Animated: { View: 'AnimatedView' },
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 0.5 },
}));
vi.mock('./motion', () => ({ PressScale: 'Pressable', useIndicatorX: () => 0 }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/Themed', () => ({ Text: 'Text', LIST_HEADER_TEXT_SCALE: 2, useColors: () => ({ tint: 't', onTint: 'o', text: 'x', error: 'e', surface2: 'f', background: '#FFFFFF', textMuted: 'm', chromeIndicator: 'i', chromeSegment: 's', actionText: 'a' }) }));
import { Chip, ChipRow, CHIP_HEIGHT } from './Chips';
import { SegmentedControl, SEGMENT_HEIGHT } from './SegmentedControl';
import { FilterButton, SearchLauncher, SearchRow } from './SearchField';
import { MIN_TOUCH } from './touch';
import { layout } from '@/constants/Colors';

const flat = (style: any): any => Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : typeof style === 'function' ? flat(style({ pressed: false })) : style ?? {};

it('draws 34pt chips inside 44pt pressables, and the row pulls back so spacing is unchanged', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<ChipRow><Chip label="Needs a check · 2" selected={false} onPress={vi.fn()} /></ChipRow>));
    const target = r.container.queryAll(n => n.type === 'Pressable')[0];
    expect(flat(target.props.style).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(flat(target.queryAll(n => n.type === 'View')[0].props.style).minHeight).toBe(CHIP_HEIGHT);
    const row = flat(r.container.queryAll(n => n.type === 'View')[0].props.style);
    expect(row.marginTop).toBe(-(MIN_TOUCH - CHIP_HEIGHT) / 2);
  } finally { await act(async () => r.unmount()); }
});

it('makes each 32pt segment a 44pt touch target over a 36pt track', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SegmentedControl accessibilityLabel="Grocery view" value="toBuy" onChange={vi.fn()}
      options={[{ value: 'toBuy', label: 'To buy' }, { value: 'all', label: 'All' }]} />));
    const segments = r.container.queryAll(n => n.type === 'Pressable');
    expect(segments).toHaveLength(2);
    for (const segment of segments) {
      const target = flat(segment.props.style);
      expect(target.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
      expect(flat(segment.queryAll(n => n.type === 'View')[0].props.style).minHeight).toBe(SEGMENT_HEIGHT);
      expect(SEGMENT_HEIGHT + target.paddingVertical * 2).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  } finally { await act(async () => r.unmount()); }
});

it('gives the filter button and search launcher a full 44pt pressable target', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRow><SearchLauncher /><FilterButton count={2} onPress={vi.fn()} /></SearchRow>));
    const filter = r.container.queryAll(n => n.props.testID === 'filter-button')[0];
    const launcher = r.container.queryAll(n => n.props.testID === 'search-launcher')[0];
    expect(flat(filter.props.style).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(flat(filter.props.style).minWidth).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(flat(launcher.props.style).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  } finally { await act(async () => r.unmount()); }
});

it('caps chip text scale so chips stay smaller than the screen title, and wraps when asked', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<ChipRow wrap><Chip label="Under 30 min" onPress={vi.fn()} /><Chip label="What can I make?" onPress={vi.fn()} /></ChipRow>));
    expect(r.container.queryAll(n => n.type === 'ScrollView')).toHaveLength(0);
    const wrapRow = r.container.queryAll(n => n.type === 'View' && flat(n.props.style).flexWrap === 'wrap')[0];
    expect(wrapRow).toBeDefined();
    for (const label of r.container.queryAll(n => n.type === 'Text')) {
      expect(label.props.maxFontSizeMultiplier).toBeLessThanOrEqual(2);
    }
    expect(layout.margin).toBe(16);
  } finally { await act(async () => r.unmount()); }
});

it('keeps a chip the same size when it is selected (UI-07)', async () => {
  const r = createRoot();
  const box = () => flat(r.container.queryAll(n => n.type === 'Pressable')[0].queryAll(n => n.type === 'View')[0].props.style);
  try {
    await act(async () => r.render(<Chip label="Under 30 min" icon="flash-outline" selected={false} onPress={vi.fn()} />));
    const before = box();
    await act(async () => r.render(<Chip label="Under 30 min" icon="flash-outline" selected onPress={vi.fn()} />));
    const after = box();
    expect(before.borderWidth).toBe(1);
    expect(after.borderWidth).toBe(before.borderWidth);
    expect(after.paddingHorizontal).toBe(before.paddingHorizontal);
  } finally { await act(async () => r.unmount()); }
});
