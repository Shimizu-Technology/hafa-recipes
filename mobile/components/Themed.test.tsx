import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';
import Colors from '@/constants/Colors';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const metrics = vi.hoisted(() => ({ fontScale: 1, nativeId: 0 }));
vi.mock('react-native', () => ({ useWindowDimensions: () => metrics, Text: (props: any) => { const [id] = React.useState(() => ++metrics.nativeId); return React.createElement('Text', { ...props, nativeId: id }, props.children); }, View: 'View', TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', StyleSheet: { create: (s: unknown) => s, flatten: (s: unknown) => Array.isArray(s) ? Object.assign({}, ...s) : s } }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('./useColorScheme', () => ({ useColorScheme: () => 'dark' }));
vi.mock('./Animated', () => ({ ScalePressable: 'ScalePressable' }));
import { Button, Card, Chip, IconButton, Input, Text, TextInput, TextScaleContext, SectionHeader } from './Themed';

describe('shared controls', () => {
  it('allows primary text, inputs, buttons and chips to scale without a cap', async () => {
    const r = createRoot();
    await act(async () => r.render(<><Text>Recipe</Text><Input value="" onChangeText={vi.fn()} /><Chip label="A long choice" onPress={vi.fn()} /><Button title="Apply filters" onPress={vi.fn()} /></>));
    const labels = r.container.queryAll(n => n.type === 'Text' || n.type === 'TextInput');
    expect(labels.length).toBe(4);
    labels.forEach(n => expect(n.props.maxFontSizeMultiplier).toBeUndefined());
    await act(async () => r.unmount());
  });

  it('centres multiline chip labels and gives body overrides proportional leading', async () => {
    const r = createRoot();
    await act(async () => r.render(<><Text style={{ fontSize: 28 }}>A long recipe</Text><Chip label="Under thirty minutes" selected onPress={vi.fn()} /></>));
    const labels = r.container.queryAll(n => n.type === 'Text');
    expect(labels[0].props.style[0].lineHeight).toBe(34);
    expect(Object.assign({}, ...labels[1].props.style)).toMatchObject({ lineHeight: 17.99, textAlign: 'center', includeFontPadding: false });
    await act(async () => r.unmount());
  });

  it('keeps the chip border and label weight when selected, so it never changes size (UI-07)', async () => {
    const r = createRoot();
    const shape = () => ({ box: r.container.queryAll(n => n.type === 'View')[0].props.style[0], label: Object.assign({}, ...r.container.queryAll(n => n.type === 'Text')[0].props.style) });
    await act(async () => r.render(<Chip label="Dinner" selected={false} onPress={vi.fn()} />));
    const before = shape();
    await act(async () => r.render(<Chip label="Dinner" selected onPress={vi.fn()} />));
    const after = shape();
    expect(after.box.borderWidth).toBe(before.box.borderWidth);
    expect(after.box.paddingHorizontal).toBe(before.box.paddingHorizontal);
    expect(after.label.fontWeight).toBe(before.label.fontWeight);
    await act(async () => r.unmount());
  });

  it('keeps short chips and small buttons at least 44pt in both dimensions', async () => {
    const r = createRoot();
    await act(async () => r.render(<><Chip label="A" size="sm" onPress={vi.fn()} /><Button title="+" size="sm" onPress={vi.fn()} /></>));
    const chip = r.container.queryAll(n => n.type === 'View')[0];
    const button = r.container.queryAll(n => n.type === 'ScalePressable')[1];
    expect(chip.props.style[0]).toMatchObject({ minHeight: 44, minWidth: 44 });
    expect(button.props.style[0]).toMatchObject({ minHeight: 44, minWidth: 44 });
    await act(async () => r.unmount());
  });

  it('names clear actions, preserves the field label, and clears only that field', async () => {
    const change = vi.fn(); const r = createRoot();
    await act(async () => r.render(<Input value="rice" accessibilityLabel="Search recipes" onChangeText={change} />));
    const field = r.container.queryAll(n => n.type === 'TextInput')[0];
    const clear = r.container.queryAll(n => n.type === 'ScalePressable')[0];
    expect(field.props.accessibilityLabel).toBe('Search recipes');
    expect(clear.props.accessibilityLabel).toBe('Clear Search recipes');
    expect(clear.props.style[0]).toMatchObject({ minWidth: 44, minHeight: 44 });
    await act(async () => clear.props.onPress());
    expect(change).toHaveBeenCalledWith('');
    await act(async () => r.unmount());
  });

  it.each(['radio', 'checkbox'] as const)('announces a selected %s with a neutral fill and 44pt target', async (role) => {
    const r = createRoot(); const press = vi.fn();
    await act(async () => r.render(<Chip label="Breakfast" selected onPress={press} accessibilityRole={role} size="sm" />));
    const chip = r.container.queryAll(n => n.type === 'ScalePressable')[0];
    expect(chip.props.accessibilityLabel).toBe('Breakfast');
    expect(chip.props.accessibilityRole).toBe(role);
    expect(chip.props.accessibilityState).toEqual({ selected: true, checked: true });
    const surface = r.container.queryAll(n => n.type === 'View')[0];
    expect(surface.props.style[0]).toMatchObject({ minHeight: 44, backgroundColor: Colors.dark.ink });
    await act(async () => chip.props.onPress());
    expect(press).toHaveBeenCalledOnce();
    await act(async () => r.unmount());
  });

  it('keeps busy buttons disabled and icon names explicit', async () => {
    const r = createRoot();
    await act(async () => r.render(<><Button title="Save" onPress={vi.fn()} loading /><IconButton icon="refresh-outline" accessibilityLabel="Refresh grocery list" onPress={vi.fn()} /></>));
    const controls = r.container.queryAll(n => n.type === 'ScalePressable');
    expect(controls[0].props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(controls[0].props.disabled).toBe(true);
    expect(controls[1].props.accessibilityLabel).toBe('Refresh grocery list');
    expect(controls[1].props.style[0]).toMatchObject({ minHeight: 44, minWidth: 44 });
    await act(async () => r.unmount());
  });

  it('gives resting cards no border, reserving shadows for elevated layers', async () => {
    const r = createRoot();
    await act(async () => r.render(<><Card>Resting</Card><Card elevated>Floating</Card></>));
    const cards = r.container.queryAll(n => n.type === 'View');
    expect(cards[0].props.style[0].borderWidth).toBeUndefined();
    expect(cards[0].props.style[0].shadowOpacity).toBeUndefined();
    expect(cards[1].props.style[0].shadowOpacity).toBeGreaterThan(0);
    await act(async () => r.unmount());
  });
});

it('keeps ingredient quantities and notes at the parent’s scaled text size and leading', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<Text style={{ fontSize: 28, lineHeight: 40 }}><Text style={{ fontWeight: '600' }}>2 cups </Text>flour<Text style={{ color: Colors.dark.textMuted }}> (sifted)</Text></Text>));
    const nodes = r.container.queryAll(n => n.type === 'Text');
    expect(nodes).toHaveLength(3);
    for (const node of nodes) expect(node.props.style[0]).toMatchObject({ fontSize: 28, lineHeight: 40 });
  } finally { await act(async () => r.unmount()); }
});

it('remeasures native text after a system font-size change without doubling nested metrics', async () => {
  const r = createRoot();
  const press = vi.fn();
  const page = () => <><Text style={{ fontSize: 17, lineHeight: 24 }}>Oil<Text style={{ fontWeight: '600' }}> 1 cup</Text></Text><Button title="Import recipes" onPress={press} /><Chip label="Favorites" onPress={vi.fn()} /></>;
  try {
    await act(async () => r.render(page()));
    const before = r.container.queryAll(n => n.type === 'Text').map(n => n.props.nativeId);
    metrics.fontScale = 1.4;
    await act(async () => r.render(page()));
    const after = r.container.queryAll(n => n.type === 'Text');
    expect(after).toHaveLength(4);
    expect(after.every(n => !before.includes(n.props.nativeId))).toBe(true);
    after.slice(0, 2).forEach(n => expect(n.props.style[0]).toMatchObject({ fontSize: 17, lineHeight: 24 }));
    await act(async () => r.container.queryAll(n => n.type === 'ScalePressable')[0].props.onPress());
    expect(press).toHaveBeenCalledOnce();
  } finally { await act(async () => r.unmount()); metrics.fontScale = 1; }
});

it('applies app scale once across shared text, nested text, controls, section headings and inputs, leaving system scaling native', async () => {
  const r = createRoot();
  const page = () => <TextScaleContext.Provider value={1.3}><Text style={{ fontSize: 20, lineHeight: 28 }}>Body<Text>Nested</Text></Text><Button title="Save" onPress={vi.fn()} /><Chip label="Dinner" /><SectionHeader title="Ingredients" subtitle="For four" /><Input value="" onChangeText={vi.fn()} /><TextInput style={{ fontSize: 20, lineHeight: 28 }} /></TextScaleContext.Provider>;
  try {
    metrics.fontScale = 2;
    await act(async () => r.render(page()));
    const labels = r.container.queryAll(n => n.type === 'Text' || n.type === 'TextInput');
    const sizes = labels.map(n => Object.assign({}, ...n.props.style).fontSize);
    expect(sizes).toEqual([26, 26, 22, 17, 26, 17, 22, 26]);
    expect(Object.assign({}, ...labels[7].props.style).minHeight).toBeGreaterThanOrEqual(72);
    labels.forEach(n => expect(n.props.allowFontScaling).not.toBe(false));
    // Text designed at 20 or more stops growing; a 17pt button label the app has made 22pt doesn't, and a span follows the text around it.
    expect(labels.map(n => n.props.maxFontSizeMultiplier)).toEqual([2.75, undefined, undefined, undefined, 2.75, undefined, undefined, undefined]);
    expect(Object.assign({}, ...labels[1].props.style).lineHeight).toBe(35.99);
    metrics.fontScale = 1;
    await act(async () => r.render(page()));
    expect(r.container.queryAll(n => n.type === 'Text')[0].props.style[0].fontSize).toBe(26);
  } finally { await act(async () => r.unmount()); metrics.fontScale = 1; }
});

it("fits a title's longest word to its width and keeps a caller's own limit", async () => {
  const r = createRoot();
  try {
    metrics.fontScale = 2;
    await act(async () => r.render(<TextScaleContext.Provider value={1.3}><Text fitWidth={200} style={{ fontSize: 28 }}>Chicken Kelaguen</Text><Text maxFontSizeMultiplier={1.6}>Steps</Text><TextInput maxFontSizeMultiplier={1.6} style={{ fontSize: 20, lineHeight: 28, padding: 8 }} /></TextScaleContext.Provider>));
    const [title, option] = r.container.queryAll(n => n.type === 'Text').map(n => n.props.maxFontSizeMultiplier);
    expect(title * 28 * 1.3 * 4.29).toBeLessThanOrEqual(200);
    expect(option).toBe(1.23);
    // A field takes the same limit, and its box is measured with it, not with the larger system size.
    const field = r.container.queryAll(n => n.type === 'TextInput')[0];
    expect(field.props.maxFontSizeMultiplier).toBe(1.23);
    expect(Object.assign({}, ...field.props.style).minHeight).toBe(Math.ceil(28 * 1.3 * 1.23 + 16));
  } finally { await act(async () => r.unmount()); metrics.fontScale = 1; }
});

it('keeps a button that’s off readable: about 3:1 for its words and glyph, in light and dark', async () => {
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const over = (top: string, under: string, opacity: number) => rgb(top).map((v, i) => v * opacity + rgb(under)[i] * (1 - opacity));
  const light = (c: number[]) => { const [r, g, b] = c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a: number[], b: number[]) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const r = createRoot();
  await act(async () => r.render(<><Button title="Import" onPress={vi.fn()} disabled /><Button title="Import" onPress={vi.fn()} loading /><IconButton icon="arrow-back" accessibilityLabel="Back" onPress={vi.fn()} disabled /></>));
  const [off, busy, icon] = r.container.queryAll(n => n.type === 'ScalePressable').map(n => n.props.disabledOpacity);
  // A button that's working keeps its own colors, dimmed as before.
  expect(busy).toBeUndefined();
  for (const c of [Colors.light, Colors.dark]) for (const page of [c.background, c.backgroundElevated]) {
    expect(ratio(over(c.textMuted, page, off), over(c.border, page, off))).toBeGreaterThanOrEqual(3);
    expect(ratio(over(c.textMuted, page, icon), rgb(page))).toBeGreaterThanOrEqual(3);
  }
  await act(async () => r.unmount());
});
