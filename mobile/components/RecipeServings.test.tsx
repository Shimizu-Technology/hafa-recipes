import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ width: 320, fontScale: m.fontScale }), View: 'View', TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: (styles: any) => styles },
}));
vi.mock('@/components/Icon', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', async () => ({ TextScaleContext: (await import('react')).createContext(1), Text: 'Text', useColors: () => ({}) }));
import { RecipeServings } from './RecipeServings';

const show = async (servings: number) => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => root.render(<RecipeServings servings={servings} written={4} planned={null} open onChange={vi.fn()} onReset={vi.fn()} />));
  return root;
};

// What's drawn in the same order with the same invisible text takes the same room, so + stays under the finger (UI-07).
it.each([1, 3.57])('keeps − and + where they are when the count gets longer (text at %s)', async (fontScale) => {
  m.fontScale = fontScale;
  const layout = async (servings: number) => {
    const root = await show(servings);
    const seen = root.container.queryAll(node => node.type === 'TouchableOpacity' || (node.type === 'Text' && node.props.accessible === false))
      .map(node => node.props.accessibilityLabel ?? node.props.children);
    await act(async () => root.unmount());
    return seen;
  };
  const before = await layout(4);
  expect(await layout(5)).toEqual(before);
  expect(before).toContain('99 servings, up from 4');
  // Stacked, the count goes under the buttons, so its lines push nothing that was just tapped.
  expect(before.indexOf('Increase servings') < before.indexOf('99 servings, up from 4')).toBe(fontScale > 1);
});

it('leaves nothing behind when Scale closes at the recipe’s own servings, and keeps the line under “Back to 4”', async () => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  const at = (servings: number, open: boolean) => act(async () => root.render(<RecipeServings servings={servings} written={4} planned={null} open={open} onChange={vi.fn()} onReset={vi.fn()} />));
  const shown = () => root.container.queryAll(node => node.type === 'View').length > 0;
  await at(4, false); expect(shown()).toBe(false);
  await at(8, true); await at(4, true); await at(4, false); expect(shown()).toBe(false);
  await at(8, true); await at(8, false); expect(shown()).toBe(true);
  await at(4, false); expect(shown()).toBe(true);
  await act(async () => root.unmount());
});
