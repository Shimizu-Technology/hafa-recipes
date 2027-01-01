import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const phone = vi.hoisted(() => ({ width: 402, fontScale: 1 }));
vi.mock('react-native', () => ({ Modal: 'Modal', ScrollView: 'ScrollView', StyleSheet: { create: (styles: unknown) => styles }, TouchableOpacity: 'TouchableOpacity', View: 'View', useWindowDimensions: () => phone }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@/hooks/useSheetTop', () => ({ useSheetTop: () => 16 }));
vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/hooks/useGrocery', () => ({ groceryKeys: {} }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({}) }));
vi.mock('@/components/Themed', async () => ({ Button: 'Button', IconButton: 'IconButton', Text: 'Text', TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1), View: 'View', useColors: () => ({}) }));
vi.mock('@/constants/Colors', () => ({ radius: { md: 12 }, spacing: { lg: 24 } }));

import { PlannedMealSheet } from '@/components/PlannedMealSheet';
import type { MealPlanEntry } from '@/types/recipe';

const entry = { id: 'entry-1', date: '2026-12-30', meal_type: 'dinner', recipe_title: 'Chicken Kelaguen', servings: '4 people', planned_servings: null } as MealPlanEntry;
const meals = [{ type: 'lunch', label: 'Lunch' }, { type: 'dinner', label: 'Dinner' }] as const;

async function open(meal = entry, saving = false) {
  const root = createRoot({ textComponentTypes: ['Text'] }), onSave = vi.fn(), onRemove = vi.fn(), onClose = vi.fn();
  await act(async () => root.render(<PlannedMealSheet entry={meal} meals={meals} saving={saving} onSave={onSave} onRemove={onRemove} onClose={onClose} />));
  const named = (label: string | RegExp, value: unknown) => typeof label === 'string' ? value === label : label.test(String(value));
  const find = (label: string | RegExp) => root.container.queryAll(node => named(label, node.props.accessibilityLabel) || named(label, node.props.title))[0];
  return { root, onSave, onRemove, onClose, find, press: (label: string | RegExp) => act(async () => find(label).props.onPress()) };
}

it('moves a meal into next year’s first week, sending only what changed', async () => {
  const { root, onSave, find, press } = await open();
  try {
    expect(find('Save changes').props.disabled).toBe(true);
    await press('Later week');
    await press(/^Monday, January 4/);
    await press('Lunch');
    await press('Save changes');
    expect(onSave).toHaveBeenCalledWith({ date: '2027-01-04', meal_type: 'lunch' });
    // Back where it was, there is nothing to save.
    await press('Earlier week'); await press(/^Wednesday, December 30/); await press('Dinner');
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

it('says the year of a day outside this one, and which day is chosen', async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12), toFake: ['Date'] });
  const { root, find, press } = await open();
  try {
    expect(find('Wednesday, December 30').props.accessibilityState).toEqual({ checked: true });
    await press('Later week');
    expect(find('Monday, January 4, 2027').props.accessibilityState).toEqual({ checked: false });
  } finally { await act(async () => root.unmount()); vi.useRealTimers(); }
});

it('stays open until a change has been saved', async () => {
  const { root, onClose, find } = await open(entry, true);
  try {
    // What was chosen is on its way, so nothing on screen can still change.
    for (const label of ['Save changes', 'Cancel', 'Earlier week', 'Later week', /^Thursday, December 31/, 'Lunch', 'One serving fewer', 'One serving more']) expect(find(label).props.disabled).toBe(true);
    expect(find('Planned servings').props.editable).toBe(false);
    const sheet = root.container.queryAll(node => node.type === 'Modal')[0].props;
    expect(sheet.allowSwipeDismissal).toBe(false);
    await act(async () => sheet.onRequestClose());
    expect(onClose).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it.each([[320, 1], [360, 1], [375, 1], [320, 3.57]])('gives every day a 44-point target that fits (%s wide, text at %s)', async (width, fontScale) => {
  Object.assign(phone, { width, fontScale });
  const { root } = await open();
  try {
    const days = root.container.queryAll(node => node.props.accessibilityLabel === 'Day')[0];
    expect(days.props.accessibilityRole).toBe('radiogroup');
    const wide = days.queryAll(node => node.props.accessibilityRole === 'radio').map(node => Object.assign({}, ...node.props.style).width);
    expect(wide).toHaveLength(7);
    for (const one of wide) { expect(one).toBeGreaterThanOrEqual(44); expect(one).toBeLessThanOrEqual(width - 40); }
  } finally { await act(async () => root.unmount()); Object.assign(phone, { width: 402, fontScale: 1 }); }
});
