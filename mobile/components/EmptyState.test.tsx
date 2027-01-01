import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const metrics = vi.hoisted(() => ({ width: 402, height: 874, fontScale: 1, scheme: 'light' }));
vi.mock('react-native', () => ({ View: 'View', Image: 'Image', useWindowDimensions: () => metrics, StyleSheet: { create: (v: any) => v } }));
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => metrics.scheme }));
vi.mock('@/components/Themed', async () => ({ TextScaleContext: (await import('react')).createContext(1), Text: 'Text', useColors: () => ({}) }));
import { drawingHeight, EmptyState } from './EmptyState';

beforeEach(() => { Object.assign(metrics, { height: 874, fontScale: 1, scheme: 'light' }); });

async function render(element: React.ReactElement) {
  const root = createRoot();
  await act(async () => root.render(element));
  return root;
}

it('gives the words the room: the drawing shrinks, then goes', () => {
  expect(drawingHeight(874, 1)).toBe(160);
  expect(drawingHeight(667, 1)).toBe(112); // The smallest phone.
  expect(drawingHeight(667, 1.3)).toBe(0);
  expect(drawingHeight(874, 3.1)).toBe(0); // The largest text.
  expect(drawingHeight(874, 1, true)).toBe(112); // More above it.
  expect(drawingHeight(667, 1, true)).toBe(64);
  expect(drawingHeight(667, 1.1, true)).toBe(0);
});

it.each(['light', 'dark'])('leaves the drawing out of VoiceOver and reads the title as a heading in %s', async scheme => {
  metrics.scheme = scheme;
  const root = await render(<EmptyState drawing="pantry" title="Your pantry is empty" body="Add what you always have." />);
  try {
    const image = root.container.queryAll(n => n.type === 'Image')[0];
    expect(image.props).toMatchObject({ accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no' });
    expect(String(image.props.source)).toContain(`pantry-${scheme}`);
    expect(root.container.queryAll(n => n.props.accessibilityRole === 'header')[0].props.children).toBe('Your pantry is empty');
  } finally { await act(async () => root.unmount()); }
});

it('has no empty heading when the screen’s own name says it', async () => {
  const root = await render(<EmptyState drawing="make" body="Add what you have." />);
  try {
    expect(root.container.queryAll(n => n.type === 'Text').map(n => n.props.children)).toEqual(['Add what you have.']);
    expect(root.container.queryAll(n => n.props.accessibilityRole === 'header')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); }
});

it('starts at the same height with or without a drawing', async () => {
  const [plain, drawn] = [await render(<EmptyState title="A" body="B" />), await render(<EmptyState drawing="collections" title="A" body="B" />)];
  try {
    const top = (root: typeof plain) => root.container.queryAll(n => n.type === 'View')[0].props.style.paddingTop;
    expect(top(plain)).toBe(top(drawn));
    expect(plain.container.queryAll(n => n.type === 'Image')).toHaveLength(0);
  } finally { await act(async () => { plain.unmount(); drawn.unmount(); }); }
});
