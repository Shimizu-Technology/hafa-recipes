import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator', Modal: 'Modal', ScrollView: 'ScrollView', TouchableOpacity: 'TouchableOpacity', View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }, useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({ TextScaleContext: (await import('react')).createContext(1), Button: 'Button', Text: 'Text', View: 'View', useColors: () => ({}) }));

import { PlanGroceryReview } from './PlanGroceryReview';
import type { PlanGroceryReview as Review } from '@/types/recipe';

const source = [{ recipe_id: 'a', recipe_title: 'Kelaguen', meals: 1 }];
const REVIEW: Review = {
  list_id: 'l', preview_token: 'one', items_added: 3, items_missing_amount: 0, items_unscaled: 0, recipes_processed: 1,
  items: ['chicken', 'water', 'onion'].map((name) => ({ name, quantity: '1', unit: null, recipe_title: 'Kelaguen', unscaled: false })),
  lines: ['chicken', 'water', 'onion'].map((name, index) => ({
    name, unit: null, quantity: '1', missing: 0, apart: [], at_home: name === 'water', items: [index], sources: source,
  })),
  on_list: [],
};

async function open(over: Partial<React.ComponentProps<typeof PlanGroceryReview>> = {}) {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  const onConfirm = vi.fn();
  const render = (props: Partial<React.ComponentProps<typeof PlanGroceryReview>> = {}) => act(async () => renderer.render(
    <PlanGroceryReview visible days="Fri to Sun" review={REVIEW} pendingSkip={null} isError={false} canConfirm isAdding={false}
      onRetry={vi.fn()} onClose={vi.fn()} onConfirm={onConfirm} {...over} {...props} />));
  await render();
  const rows = () => renderer.container.queryAll((node) => node.props.accessibilityRole === 'checkbox');
  const add = () => renderer.container.queryAll((node) => node.type === 'Button')[0].props;
  const words = () => JSON.stringify(renderer.container.toJSON());
  return { render, rows, add, words, onConfirm };
}

it('adds what is ticked and leaves out the rest', async () => {
  const sheet = await open();
  expect(sheet.rows().map((row) => row.props.accessibilityState.checked)).toEqual([true, false, true]);
  expect(sheet.rows()[0].props.accessibilityLabel).toBe('1 chicken. Kelaguen');
  expect(sheet.add().title).toBe('Add 2 items');
  await act(async () => sheet.rows()[0].props.onPress());
  expect(sheet.add().title).toBe('Add 1 item');
  await act(async () => sheet.add().onPress());
  expect(sheet.onConfirm).toHaveBeenCalledWith([0, 1]);
  await act(async () => sheet.rows()[2].props.onPress());
  expect(sheet.add()).toMatchObject({ title: 'Check what you need', disabled: true });
});

it('keeps choices while the same review refreshes, and starts over when the plan changed', async () => {
  const sheet = await open();
  await act(async () => sheet.rows()[1].props.onPress());
  await sheet.render({ review: { ...REVIEW, on_list: [{ line: 0, same_recipes: false }] } });
  expect(sheet.add().title).toBe('Add 3 items');
  await sheet.render({ review: { ...REVIEW, preview_token: 'two' } });
  expect(sheet.add().title).toBe('Add 2 items');
});

it('starts from the suggested ticks each time it opens, so the same days are not added twice', async () => {
  const sheet = await open();
  await act(async () => sheet.rows()[2].props.onPress());
  expect(sheet.add().title).toBe('Add 1 item');
  await sheet.render({ visible: false });
  await sheet.render({ review: { ...REVIEW, on_list: [{ line: 0, same_recipes: true }] } });
  expect(sheet.rows().map((row) => row.props.accessibilityState.checked)).toEqual([false, false, true]);
});

it('says when these days were already added', async () => {
  const sheet = await open({ review: { ...REVIEW, on_list: [{ line: 0, same_recipes: true }, { line: 2, same_recipes: true }] } });
  expect(sheet.words()).toContain('Everything for these days is already on your list. Check anything you need more of.');
  expect(sheet.words()).not.toContain('Already on your list'); // Said once, not on every line.
  expect(sheet.add().disabled).toBe(true);
  const water = { ...REVIEW, lines: [REVIEW.lines[1]] };
  await sheet.render({ review: water });
  expect(sheet.words()).not.toContain('Everything for these days');
});

it('holds the choices of an addition that may have reached the server', async () => {
  const sheet = await open({ pendingSkip: [0, 1] });
  expect(sheet.rows().map((row) => [row.props.accessibilityState.checked, row.props.disabled])).toEqual([[false, true], [false, true], [true, true]]);
  await act(async () => sheet.add().onPress());
  expect(sheet.onConfirm).toHaveBeenCalledWith([0, 1]);
});

it('offers only what is missing, and leaves what it cannot compare unticked', async () => {
  const sheet = await open({ review: { ...REVIEW, on_list: [
    { line: 0, same_recipes: false, unsure: true },
    { line: 2, same_recipes: false, have: '1', have_checked: null, still: { name: 'onion', unit: null, quantity: '1', apart: [], missing: 0, sources: [{ recipe_id: 'b', recipe_title: 'Kådun Pika', meals: 1 }] } },
  ] } });
  expect(sheet.rows().map((row) => [row.props.accessibilityState.checked, row.props.accessibilityLabel])).toEqual([
    [false, '1 chicken. Kelaguen. Already on your list'], [false, '1 water. Kelaguen'], [true, '1 more onion. Kådun Pika. 1 already on your list'],
  ]);
  await act(async () => sheet.add().onPress());
  expect(sheet.onConfirm).toHaveBeenCalledWith([0, 1]);
});

it('keeps a tick while the same things would be added, and starts again when something else got there', async () => {
  const still = { name: 'onion', unit: null, quantity: '1', apart: [], missing: 0, sources: [] };
  const withList = (...on_list: object[]) => ({ review: { ...REVIEW, on_list } as any });
  const ticks = () => sheet.rows().map((row) => row.props.accessibilityState.checked);
  const sheet = await open(withList({ line: 2, same_recipes: false, have: '1', still }));
  await act(async () => sheet.rows()[1].props.onPress());
  expect(ticks()).toEqual([true, true, true]);
  // Someone in the store put the other onion in the cart.
  await sheet.render(withList({ line: 2, same_recipes: false, have_checked: '1', checked: 'all', still }));
  expect(ticks()).toEqual([true, true, true]);
  // Someone added the chicken. The plan is the same, so its token is too.
  await sheet.render(withList({ line: 0, same_recipes: true }, { line: 2, same_recipes: false, have: '1', still }));
  expect(ticks()).toEqual([false, false, true]);
});

it('says when nothing is planned', async () => {
  const sheet = await open({ review: { ...REVIEW, items: [], lines: [], recipes_processed: 0 } });
  expect(sheet.words()).toContain('Nothing is planned for Fri to Sun.');
  expect(sheet.rows()).toHaveLength(0);
});

it('scrolls the heading with the items and keeps both buttons on one line, so large text leaves room for the list', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(<PlanGroceryReview visible days="Fri to Sun" review={REVIEW} pendingSkip={null} isError={false} canConfirm isAdding={false} onRetry={vi.fn()} onConfirm={vi.fn()} onClose={vi.fn()} />));
    const list = root.container.queryAll(node => node.type === 'ScrollView')[0];
    expect(list.queryAll(node => node.props.accessibilityRole === 'header')).toHaveLength(1);
    expect(root.container.queryAll(node => node.props.accessibilityRole === 'header')).toHaveLength(1);
    expect(root.container.queryAll(node => node.type === 'Button').map(node => node.props.pinned)).toEqual([true, true]);
  } finally { await act(async () => root.unmount()); }
});
