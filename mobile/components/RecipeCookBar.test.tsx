import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
function host(name: string) { return (props: any) => React.createElement(name, props, props.children); }
const phone = vi.hoisted(() => ({ width: 390, fontScale: 1 }));
vi.mock('react-native', () => ({ useWindowDimensions: () => phone, StyleSheet: { create: (value: any) => value, hairlineWidth: 0.5 }, View: host('View') }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
vi.mock('@/components/Animated', () => ({ ScalePressable: host('Button') }));
vi.mock('@/components/Icon', () => ({ default: host('Icon') }));
vi.mock('@/components/Themed', async () => ({ PINNED_TEXT_SCALE: 1.6, TextScaleContext: (await import('react')).createContext(1), Text: host('Text'), useColors: () => ({}) }));
import { RecipeCookBar } from './RecipeCookBar';

it('names both actions for VoiceOver and keeps Save the same width when it becomes Saved', async () => {
  const root = createRoot();
  const cook = vi.fn(), save = vi.fn();
  const buttons = () => root.container.queryAll(node => node.type === 'Button');
  const words = () => root.container.queryAll(node => node.type === 'Text').map(node => node.props.children);
  const render = (saved: boolean, busy = false) => act(async () => root.render(<RecipeCookBar primary={{ title: 'Start cooking', onPress: cook }} save={{ saved, busy, onPress: save }} />));
  try {
    await render(false);
    expect(buttons().map(node => node.props.accessibilityLabel)).toEqual(['Save recipe', 'Start cooking']);
    // "Saved" holds the width from the start, unseen.
    expect(words()).toEqual(['Saved', 'Save', 'Start cooking']);
    for (const button of buttons()) await act(async () => button.props.onPress());
    expect(cook).toHaveBeenCalledOnce(); expect(save).toHaveBeenCalledOnce();
    await render(true);
    expect(buttons()[0].props.accessibilityLabel).toBe('Saved. Remove from your library');
    expect(buttons()[0].props.accessibilityState.selected).toBe(true);
    await render(true, true);
    expect(buttons()[0].props.disabled).toBe(true);
    await act(async () => root.render(<RecipeCookBar />));
    expect(root.container.queryAll(() => true)).toHaveLength(0);
  } finally { await act(async () => root.unmount()); }
});

it('leaves Start cooking its room on the narrowest phone with larger text', async () => {
  const root = createRoot();
  const words = () => root.container.queryAll(node => node.type === 'Text').map(node => node.props.children);
  const names = () => root.container.queryAll(node => node.type === 'Button').map(node => node.props.accessibilityLabel);
  const save = { saved: false, busy: false, onPress: vi.fn() };
  const render = (primary = true) => act(async () => root.render(<RecipeCookBar primary={primary ? { title: 'Start cooking', onPress: vi.fn() } : undefined} save={save} />));
  try {
    phone.width = 320;
    await render();
    expect(words()).toContain('Save');
    phone.fontScale = 1.6;
    await render();
    expect(words()).toEqual(['Start cooking']);
    expect(names()).toEqual(['Save recipe', 'Start cooking']);
    // Alone in the bar, Save keeps its word.
    await render(false);
    expect(words()).toContain('Save');
  } finally { phone.width = 390; phone.fontScale = 1; await act(async () => root.unmount()); }
});
