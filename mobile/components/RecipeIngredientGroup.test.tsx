import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const alert = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: 'View', TouchableOpacity: 'TouchableOpacity', Alert: { alert },
  StyleSheet: { create: (styles: any) => styles, hairlineWidth: 0.5 },
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),  Card: 'Card', Text: 'Text', useColors: () => ({ text: '#000', textSecondary: '#666', actionText: '#166456', border: '#ccc', warning: '#b70' }) }));
import { RecipeIngredientGroup } from './RecipeIngredientGroup';
const ingredients = [
  { name: 'filling of choice', quantity: null, unit: null, estimatedCost: 4, notes: 'Use homemade halva or a thick chocolate spread; cool fully before assembling.', quantityEstimate: { quantity: '1.5', unit: 'cups', reason: 'Enough to fill twelve sandwich cookies.' } },
  { name: 'powdered sugar', quantity: null, unit: null },
];

it('keeps grouped names, notes, scaled estimates and costs available when checking ingredients', async () => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  const toggle = vi.fn();
  const page = (checked = false) => <RecipeIngredientGroup title="Filling and Assembly" ingredients={ingredients}
    scaleFactor={2} isScaled scaleFontSize={n => n} showCosts checked={() => checked} onToggle={toggle} />;
  try {
    await act(async () => root.render(page()));
    const buttons = () => root.container.queryAll(n => n.type === 'TouchableOpacity');
    const text = () => root.container.queryAll(n => n.type === 'Text').flatMap(n => n.props.children ?? []).filter(v => typeof v === 'string').join(' ');
    expect(text()).toContain('Filling and Assembly');
    expect(text()).toContain('3 cups');
    expect(text()).toContain('8.00');
    expect(text()).toContain('AI estimate');
    expect(text()).toContain('Amount not stated');
    expect(text()).toContain(ingredients[0].notes);
    const check = buttons().find(n => n.props.accessibilityRole === 'checkbox')!;
    expect(check.props.accessibilityState.checked).toBe(false);
    await act(async () => check.props.onPress());
    expect(toggle).toHaveBeenCalledWith(0);
    await act(async () => buttons().find(n => n.props.accessibilityRole === 'button')!.props.onPress());
    expect(alert).toHaveBeenCalledWith('AI estimate', ingredients[0].quantityEstimate!.reason);
    await act(async () => root.render(page(true)));
    expect(buttons().find(n => n.props.accessibilityRole === 'checkbox')!.props.accessibilityState.checked).toBe(true);
    expect(text()).toContain(ingredients[0].notes);
    expect(text()).toContain('AI estimate');
  } finally { await act(async () => root.unmount()); }
});

it('is one stop for VoiceOver per ingredient, with its price and notes, on the checkbox or on the words', async () => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  const list = [{ name: 'butter', quantity: '2', unit: 'tbsp', estimatedCost: 0.5, notes: 'softened' }, ingredients[0], ingredients[1]];
  const stops = () => root.container.queryAll(n => ['Text', 'TouchableOpacity'].includes(String(n.type)) && n.props.accessible !== false && n.parent?.type !== 'Text' && n.parent?.type !== 'TouchableOpacity')
    .map(n => [n.type, n.props.accessibilityLabel]);
  const page = (onToggle?: () => void) => <RecipeIngredientGroup ingredients={list} scaleFactor={2} isScaled scaleFontSize={n => n} showCosts remark={index => index === 2 ? 'For both steps' : undefined} onToggle={onToggle} />;
  const rows = ['4 tbsp butter, $1.00, softened', `3 cups filling of choice, $8.00, ${ingredients[0].notes}`, 'Why this AI estimate for filling of choice?', 'powdered sugar, Amount not stated, For both steps'];
  try {
    for (const [toggle, type] of [[vi.fn(), 'TouchableOpacity'], [undefined, 'Text']] as const) {
      await act(async () => root.render(page(toggle)));
      expect(stops()).toEqual(rows.map((label, index) => [index === 2 ? 'TouchableOpacity' : type, label]));
      for (const text of root.container.queryAll(n => n.type === 'Text' && n.props.accessible === false)) expect(text.props.accessibilityElementsHidden).toBe(true);
    }
  } finally { await act(async () => root.unmount()); }
});

it('supports read-only Cook rows without costs while retaining estimate explanations', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeIngredientGroup ingredients={ingredients} scaleFactor={1} isScaled={false} scaleFontSize={n => n * 1.4} />));
    expect(root.container.queryAll(n => n.props.accessibilityRole === 'checkbox')).toHaveLength(0);
    expect(root.container.queryAll(n => n.type === 'TouchableOpacity' && n.props.accessibilityRole === 'button')).toHaveLength(1);
  } finally { await act(async () => root.unmount()); }
});

it('shows mixed fractions in detail and Cook, keeps metric decimals, and speaks the amount naturally', async () => {
  const root = createRoot();
  const ingredients = [{ name: 'salt', quantity: '0.75', unit: 'tsp' }, { name: 'flour', quantity: '0.75', unit: 'kg' }];
  try {
    await act(async () => root.render(<RecipeIngredientGroup ingredients={ingredients} scaleFactor={2} isScaled scaleFontSize={n => n} checked={() => false} onToggle={vi.fn()} />));
    const labels = root.container.queryAll(n => ['Text', 'TouchableOpacity'].includes(String(n.type)) && n.props.accessibilityLabel).map(n => n.props.accessibilityLabel);
    expect(labels).toEqual(['1 and 1/2 tsp salt', '1.5 kg flour']);
    const text = root.container.queryAll(n => n.type === 'Text').flatMap(n => n.props.children ?? []).filter(v => typeof v === 'string').join(' ');
    expect(text).toContain('1½ tsp'); expect(text).toContain('1.5 kg');
    expect(ingredients[0].quantity).toBe('0.75');
  } finally { await act(async () => root.unmount()); }
});

it('passes selectable to group title, ingredient text, and notes when enabled', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(
      <RecipeIngredientGroup title="Filling" ingredients={ingredients} scaleFactor={1} isScaled={false} scaleFontSize={n => n} selectable />,
    ));
    const selectableTexts = root.container.queryAll(n => n.type === 'Text' && n.props.selectable === true);
    expect(selectableTexts.length).toBeGreaterThanOrEqual(4);
  } finally { await act(async () => root.unmount()); }
});
