import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const screen = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', () => ({ View: 'View', TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }, useWindowDimensions: () => screen }));
vi.mock('@/components/Icon', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', async () => ({ Text: 'Text', PINNED_TEXT_SCALE: 1.5, TextScaleContext: (await import('react')).createContext(1), useColors: () => ({}) }));
import { ClosedRow } from './EditorRow';

const moves = { canMoveUp: true, canMoveDown: true, canRemove: true, onMove: () => undefined, onRemove: () => undefined };
/** What sits side by side in the row, and how many pencils it has. */
async function show(fontScale: number, number?: string) {
  screen.fontScale = fontScale;
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => root.render(<ClosedRow number={number} text="Salt the cucumbers" accessibilityLabel="Step 14, Salt the cucumbers" onOpen={() => undefined} moves={moves} />));
  const row = root.container.queryAll(node => node.type === 'TouchableOpacity')[0];
  const seen = { beside: row.children.map(child => typeof child === 'string' ? child : child.type), pencils: root.container.queryAll(node => node.type === 'Icon').length,
    number: number ? Object.assign({}, ...root.container.queryAll(node => node.type === 'Text' && node.props.children === number)[0].props.style) : null, label: row.props.accessibilityLabel };
  await act(async () => root.unmount());
  return seen;
}

it('keeps the same room for one digit or two, so every step starts at the same place', async () => {
  const [one, two] = [await show(1, '9.'), await show(1, '14.')];
  expect(one.beside).toEqual(['Text', 'View', 'View']);
  expect(one.number.minWidth).toBe(28);
  expect(two.number.minWidth).toBe(28);
});
it('puts the number above the words in large text, with the pencil, so the words get the whole row', async () => {
  const large = await show(3, '14.');
  expect(large).toMatchObject({ beside: ['View'], pencils: 1, label: 'Step 14, Salt the cucumbers' });
});
it('keeps the pencil beside a line without a number at any size', async () => {
  for (const scale of [1, 3]) expect(await show(scale)).toMatchObject({ beside: ['View', 'View'], pencils: 1 });
});
