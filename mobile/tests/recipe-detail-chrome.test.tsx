import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ canGoBack: true, back: vi.fn(), replace: vi.fn(), focused: true, keyboard: false, report: vi.fn(), bare: vi.fn(), pillRoom: 0 }));
function host(name: string) { return (props: any) => React.createElement(name, props, props.children); }
vi.mock('react-native', () => ({
  Pressable: (props: any) => React.createElement('Pressable', props, props.children),
  StatusBar: host('StatusBar'), View: host('View'),
  StyleSheet: { create: (value: any) => value, absoluteFill: {}, hairlineWidth: 0.5 },
  useWindowDimensions: () => ({ width: 400, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: host('AnimatedView'), ScrollView: host('AnimatedScrollView') },
  Extrapolation: { CLAMP: 'clamp' }, interpolate: () => 0, runOnJS: (fn: any) => fn,
  useAnimatedReaction: () => undefined, useAnimatedScrollHandler: () => () => undefined,
  useAnimatedStyle: () => ({}), useDerivedValue: (fn: () => number) => ({ value: fn() }),
  useSharedValue: (value: number) => ({ value }),
}));
vi.mock('expo-router', () => ({ useRouter: () => ({ canGoBack: () => m.canGoBack, back: m.back, replace: m.replace }) }));
vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => m.focused }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 54, bottom: 34 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Icon') }));
vi.mock('@/components/chrome/HafaTabBar', () => ({ useKeyboardVisible: () => m.keyboard }));
vi.mock('@/lib/bottomOverlay', () => ({ ASK_PILL_HEIGHT: 48, reportScreenDock: m.report, reportRecipeWithoutPhoto: m.bare, useTimerPillRoom: () => m.pillRoom }));
vi.mock('@/components/Themed', () => ({ Text: host('Text'), useColors: () => ({ background: '#FFFFFF', text: '#000000' }) }));

import { RecipeDetailFrame, RecipeDetailScroll, recipeHeaderRanges } from '../components/RecipeDetailChrome';
const View = (props: any) => React.createElement('View', props);

it('turns the bar opaque as the photo leaves and keeps it opaque without a photo', () => {
  expect(recipeHeaderRanges(300, 106)).toEqual({ solid: [146, 194], title: [218, 250] });
  expect(recipeHeaderRanges(0, 106)).toEqual({ solid: null, title: [24, 56] });
});

it('labels every header circle and returns to the library when there is no history', async () => {
  const share = vi.fn();
  const root = createRoot();
  try {
    await act(async () => root.render(
      <RecipeDetailScroll title="Kelaguen" expectHero hero={null}
        actions={[{ icon: 'share-outline', accessibilityLabel: 'Share recipe', onPress: share }]}>
        <></>
      </RecipeDetailScroll>,
    ));
    const buttons = () => root.container.queryAll(node => node.type === 'Pressable');
    expect(buttons().map(node => node.props.accessibilityLabel)).toEqual(['Back', 'Share recipe']);
    await act(async () => buttons()[1].props.onPress());
    expect(share).toHaveBeenCalled();
    await act(async () => buttons()[0].props.onPress());
    expect(m.back).toHaveBeenCalled();
    m.canGoBack = false;
    await act(async () => buttons()[0].props.onPress());
    expect(m.replace).toHaveBeenCalledWith('/(tabs)/recipes');
    // The duplicate bar title stays out of VoiceOver; the in-page title is the heading.
    const title = root.container.queryAll(node => node.type === 'Text' && node.props.children === 'Kelaguen')[0];
    expect(title.parent?.props.accessibilityElementsHidden).toBe(true);
  } finally { await act(async () => root.unmount()); m.canGoBack = true; }
});

it('sets the status bar only while the recipe is the focused screen', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailFrame><></></RecipeDetailFrame>));
    expect(root.container.queryAll(node => node.type === 'StatusBar')[0].props.barStyle).toBe('dark-content');
    m.focused = false;
    await act(async () => root.render(<RecipeDetailFrame><></></RecipeDetailFrame>));
    expect(root.container.queryAll(node => node.type === 'StatusBar')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); m.focused = true; }
});

it('keeps each header glyph above its shadowed fill on Android', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailFrame><></></RecipeDetailFrame>));
    const button = root.container.queryAll(node => node.type === 'Pressable')[0];
    const flat = (style: any): any => Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : (style ?? {});
    const fillElevation = Math.max(...button.queryAll((node: any) => node.type === 'AnimatedView').map((node: any) => flat(node.props.style).elevation ?? 0));
    const glyph = button.queryAll((node: any) => node.type === 'Icon')[0];
    expect(fillElevation).toBeGreaterThan(0);
    expect(flat(glyph.parent?.props.style).elevation).toBeGreaterThan(fillElevation);
  } finally { await act(async () => root.unmount()); }
});

it('floats the Ask pill above the content and hides it with the keyboard', async () => {
  const root = createRoot();
  const page = () => <RecipeDetailScroll title="Kelaguen" expectHero hero={null}
    floating={(collapsed) => <View testID="pill" collapsed={collapsed} />}><></></RecipeDetailScroll>;
  try {
    await act(async () => root.render(page()));
    const pill = root.container.queryAll(node => node.props.testID === 'pill');
    expect(pill).toHaveLength(1);
    expect(pill[0].props.collapsed).toBe(false);
    m.keyboard = true;
    await act(async () => root.render(page()));
    expect(root.container.queryAll(node => node.props.testID === 'pill')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); m.keyboard = false; }
});

it('keeps the Ask pill above the pinned bar, and hides both with the keyboard', async () => {
  const root = createRoot();
  const page = () => <RecipeDetailScroll title="Kelaguen" expectHero hero={null} dock={<View testID="dock" />}
    floating={() => <View testID="pill" />}><></></RecipeDetailScroll>;
  const find = (id: string) => root.container.queryAll(node => node.props.testID === id);
  try {
    await act(async () => root.render(page()));
    // Not on top of the bar while its height is still unknown.
    expect(find('pill')).toHaveLength(0);
    await act(async () => find('dock')[0].parent!.props.onLayout({ nativeEvent: { layout: { height: 94 } } }));
    expect(find('pill')[0].parent!.props.style[1].bottom).toBe(94 + 16);
    // Toasts are told to sit above the pill, until another screen is in front.
    expect(m.report.mock.lastCall?.[1]).toBe(94 + 16 + 48);
    m.focused = false;
    await act(async () => root.render(page()));
    expect(m.report.mock.lastCall?.[1]).toBe(0);
    m.focused = true;
    m.keyboard = true;
    await act(async () => root.render(page()));
    expect(find('dock')).toHaveLength(0);
    expect(find('pill')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); m.keyboard = false; }
});

it('says when a recipe has no photo, and leaves the timer pill its room only then', async () => {
  const root = createRoot();
  const rooms = () => root.container.queryAll(node => node.type === 'View' && node.props.style?.height === 52);
  m.pillRoom = 52; m.bare.mockClear();
  try {
    await act(async () => root.render(<RecipeDetailScroll title="Kelaguen" expectHero hero={null}><></></RecipeDetailScroll>));
    expect(m.bare).not.toHaveBeenCalled();
    expect(rooms()).toHaveLength(0);
    // The photo failed: nothing was laid out for it.
    const hero = root.container.queryAll(node => node.type === 'AnimatedView' && Boolean(node.props.onLayout))[0];
    await act(async () => hero.props.onLayout({ nativeEvent: { layout: { height: 0 } } }));
    expect(m.bare).toHaveBeenLastCalledWith(expect.anything(), true);
    expect(rooms()).toHaveLength(1);
  } finally { await act(async () => root.unmount()); m.pillRoom = 0; }
  expect(m.bare).toHaveBeenLastCalledWith(expect.anything(), false);
});
