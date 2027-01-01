import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ Modal: 'Modal', ScrollView: 'ScrollView', StyleSheet: { create: (styles: unknown) => styles }, TouchableOpacity: 'TouchableOpacity', View: 'View' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@/hooks/useSheetTop', () => ({ useSheetTop: () => 16 }));
vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/hooks/useGrocery', () => ({ groceryKeys: {} }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({}) }));
vi.mock('@/components/Themed', () => ({ Button: 'Button', IconButton: 'IconButton', Text: 'Text', TextInput: 'TextInput', View: 'View', useColors: () => ({}) }));
vi.mock('@/constants/Colors', () => ({ radius: { md: 12 }, spacing: { lg: 24 } }));

import { PlannedMealSheet } from '@/components/PlannedMealSheet';
import type { MealPlanEntry } from '@/types/recipe';

const entry = { id: 'entry-1', date: '2026-12-30', meal_type: 'dinner', recipe_title: 'Chicken Kelaguen', servings: '4 people', planned_servings: null } as MealPlanEntry;
const meals = [{ type: 'lunch', label: 'Lunch' }, { type: 'dinner', label: 'Dinner' }] as const;

async function open(meal = entry) {
  const root = createRoot({ textComponentTypes: ['Text'] }), onSave = vi.fn(), onRemove = vi.fn();
  await act(async () => root.render(<PlannedMealSheet entry={meal} meals={meals} saving={false} onSave={onSave} onRemove={onRemove} onClose={vi.fn()} />));
  const find = (label: string) => root.container.queryAll(node => node.props.accessibilityLabel === label || node.props.title === label)[0];
  return { root, onSave, onRemove, find, press: (label: string) => act(async () => find(label).props.onPress()) };
}

it('moves a meal into next year’s first week, sending only what changed', async () => {
  const { root, onSave, find, press } = await open();
  try {
    expect(find('Save changes').props.disabled).toBe(true);
    await press('Later week');
    await press('Monday, Jan 4');
    await press('Lunch');
    await press('Save changes');
    expect(onSave).toHaveBeenCalledWith({ date: '2027-01-04', meal_type: 'lunch' });
    // Back where it was, there is nothing to save.
    await press('Earlier week'); await press('Wednesday, Dec 30'); await press('Dinner');
    expect(find('Save changes').props.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it('steps servings from words or a number, never below one', async () => {
  const { root, onSave, find, press } = await open();
  try {
    await press('One serving more');
    expect(find('Planned servings').props.value).toBe('5');
    await act(async () => find('Planned servings').props.onChangeText('0'));
    expect(find('Save changes').props.disabled).toBe(true);
    await press('One serving fewer');
    await press('Save changes');
    expect(onSave).toHaveBeenCalledWith({ planned_servings: 1 });
  } finally { await act(async () => root.unmount()); }
});
