import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ push: vi.fn(), keyboard: false, inset: 0, listeners: {} as Record<string, () => void> }));
vi.mock('react-native', () => ({
  Keyboard: { isVisible: () => state.keyboard, addListener: (name: string, fn: () => void) => { state.listeners[name] = fn; return { remove: vi.fn() }; } },
  Platform: { OS: 'ios' }, Pressable: 'Pressable', Text: 'Text', View: 'View', Animated: { View: 'AnimatedView' }, StyleSheet: { create: (s: unknown) => s, hairlineWidth: 0.5 },
}));
const marker = vi.hoisted(() => ({ calls: [] as number[] }));
vi.mock('@/components/chrome/motion', () => ({ PressScale: 'Pressable', useIndicatorX: (x: number) => { marker.calls.push(x); return 0; } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@/components/Themed', () => ({ Text: 'Text', useColors: () => ({ tint: '#1E7F6E', onTint: '#FFFFFF', tabIconDefault: '#68686D', chromeBar: '#FFFFFF', chromeHairline: 'hairline', chromeIndicator: 'indicator' }) }));
vi.mock('@/lib/bottomOverlay', () => ({ reportTabScreenBottomInset: (value: number) => { state.inset = value; } }));
vi.mock('@/utils/haptics', () => ({ lightHaptic: vi.fn() }));
const scroll = vi.hoisted(() => ({ toTop: vi.fn() }));
vi.mock('@/lib/tabScrollToTop', () => ({ scrollTabToTop: scroll.toTop }));
import { HafaTabBar, TAB_BAR_HEIGHT } from '@/components/chrome/HafaTabBar';

const routes = [['recipes', 'Library'], ['discover', 'Discover'], ['planner', 'Plan'], ['grocery', 'Grocery']].map(([name, title]) => ({ key: `${name}-key`, name, title }));
const navigation = { emit: vi.fn(() => ({ defaultPrevented: false })), navigate: vi.fn() };
const props = (index = 0) => ({
  state: { index, routes: routes.map(({ key, name }) => ({ key, name, params: undefined })) },
  descriptors: Object.fromEntries(routes.map(({ key, title }) => [key, { options: { title } }])),
  navigation,
}) as any;
beforeEach(() => { state.push.mockClear(); navigation.navigate.mockClear(); navigation.emit.mockClear(); scroll.toTop.mockClear(); state.keyboard = false; });

it('puts Import between Discover and Plan and announces the selected tab', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(1)} />));
    const slots = r.container.queryAll(n => n.type === 'Pressable');
    expect(slots.map(n => n.props.accessibilityLabel)).toEqual(['Library', 'Discover', 'Import a recipe', 'Plan', 'Grocery']);
    expect(slots.filter(n => n.props.accessibilityRole === 'tab').map(n => n.props.accessibilityState.selected)).toEqual([false, true, false, false]);
    expect(slots[2].props.accessibilityRole).toBe('button');
    expect(state.inset).toBe(TAB_BAR_HEIGHT + 34);
    expect(r.container.queryAll(n => n.type === 'Text').every(n => n.props.allowFontScaling === false)).toBe(true);
    expect(slots.every(n => n.props.accessibilityShowsLargeContentViewer)).toBe(true);
  } finally { await act(async () => r.unmount()); }
});

it('opens the import screen from the centre action and switches tabs', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(0)} />));
    const slots = r.container.queryAll(n => n.type === 'Pressable');
    await act(async () => slots[2].props.onPress());
    expect(state.push).toHaveBeenCalledWith('/');
    await act(async () => slots[3].props.onPress());
    expect(navigation.navigate).toHaveBeenCalledWith('planner', undefined);
    await act(async () => slots[0].props.onPress());
    expect(navigation.navigate).toHaveBeenCalledTimes(1);
  } finally { await act(async () => r.unmount()); }
});

it('steps aside while the keyboard is up', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(0)} />));
    await act(async () => state.listeners.keyboardWillShow());
    expect(r.container.queryAll(n => n.type === 'Pressable')).toHaveLength(0);
    await act(async () => state.listeners.keyboardWillHide());
    expect(r.container.queryAll(n => n.type === 'Pressable')).toHaveLength(5);
  } finally { await act(async () => r.unmount()); }
});

it('scrolls the selected tab to the top when it is tapped again, and only then', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(3)} />));
    const slot = (label: string) => r.container.queryAll(n => n.type === 'Pressable' && n.props.accessibilityLabel === label)[0];
    await act(async () => slot('Grocery').props.onPress());
    expect(navigation.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tabPress', target: 'grocery-key' }));
    expect(scroll.toTop).toHaveBeenCalledWith('grocery');
    expect(navigation.navigate).not.toHaveBeenCalled();
    scroll.toTop.mockClear();
    // Import opens its screen and never scrolls or switches the current tab.
    await act(async () => slot('Import a recipe').props.onPress());
    expect(scroll.toTop).not.toHaveBeenCalled();
    // Switching to another tab navigates instead of scrolling.
    await act(async () => slot('Library').props.onPress());
    expect(scroll.toTop).not.toHaveBeenCalled();
    expect(navigation.navigate).toHaveBeenCalledWith('recipes', undefined);
    // A listener that prevents the press wins.
    navigation.emit.mockReturnValueOnce({ defaultPrevented: true });
    await act(async () => slot('Grocery').props.onPress());
    expect(scroll.toTop).not.toHaveBeenCalled();
  } finally { await act(async () => r.unmount()); }
});

it('centres the top marker over a tab after the Import slot', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(3)} />));
    const row = r.container.queryAll(n => n.type === 'View' && typeof n.props.onLayout === 'function')[0];
    await act(async () => row.props.onLayout({ nativeEvent: { layout: { width: 500 } } }));
    // Five slots of 100pt; Grocery (route 3) sits in slot 4 because Import takes slot 2.
    expect(marker.calls.at(-1)).toBe(4 * 100 + (100 - 24) / 2);
  } finally { await act(async () => r.unmount()); }
});

it('comes back when it arrives while the keyboard is already leaving', async () => {
  // Saving a recipe with the keyboard up opens its page between "will hide" and "did hide".
  state.keyboard = true;
  const r = createRoot();
  try {
    await act(async () => r.render(<HafaTabBar {...props(0)} />));
    expect(r.container.queryAll(n => n.type === 'Pressable')).toHaveLength(0);
    state.keyboard = false;
    await act(async () => state.listeners.keyboardDidHide());
    expect(r.container.queryAll(n => n.type === 'Pressable')).toHaveLength(5);
  } finally { await act(async () => r.unmount()); }
});
