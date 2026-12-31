import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const metrics = vi.hoisted(() => ({ width: 393, fontScale: 1 }));
vi.mock('react-native', () => ({
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, addEventListener: () => ({ remove() {} }), announceForAccessibility() {} },
  Platform: { OS: 'ios' }, StyleSheet: { create: (v: any) => v, hairlineWidth: 1 }, TouchableOpacity: 'TouchableOpacity', View: 'View',
  useWindowDimensions: () => metrics,
}));
vi.mock('react-native-reanimated', () => ({ default: { View: 'AnimatedView' }, Easing: { bezier: () => undefined }, runOnJS: (f: any) => f,
  useAnimatedStyle: () => ({}), useSharedValue: (value: number) => ({ value }), withTiming: (value: number) => value }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
vi.mock('expo-router', () => ({ useSegments: () => ['(tabs)'] }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: true }) }));
vi.mock('@/components/Icon', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', async () => ({ PINNED_TEXT_SCALE: 1.6, Text: 'Text', TextScaleContext: (await import('react')).createContext(1) }));
vi.mock('@/hooks/useReduceMotion', () => ({ useReduceMotion: () => false }));
vi.mock('@/contexts/TimerContext', () => ({ useCookTimerRunning: () => false }));
vi.mock('@/contexts/CookTimerRunning', () => ({ useCookTimerRunning: () => false }));
import { TextScaleContext } from '@/components/Themed';
import { hideToast, showToast, ToastHost } from './Toast';

afterEach(() => { metrics.fontScale = 1; metrics.width = 393; });

// Beside "View list" at the largest text, the message had room for one letter per line and ran off the screen.
it.each([[1, 1, 393, false], [1, 1.3, 393, false], [1, 1.3, 320, true], [1.2, 1.3, 393, true], [3.1, 1, 393, true]])('gives the message its own line when phone size %s and app size %s on a %s wide screen need it', async (phone, app, width, stacked) => {
  metrics.fontScale = phone; metrics.width = width;
  const root = createRoot();
  try {
    await act(async () => root.render(<TextScaleContext.Provider value={app}><ToastHost /></TextScaleContext.Provider>));
    await act(async () => { showToast({ message: 'Added to your grocery list', actionLabel: 'View list', onAction: vi.fn() }); });
    const texts = root.container.queryAll((n) => n.type === 'Text');
    expect(texts.map((n) => n.props.maxFontSizeMultiplier)).toEqual([1.6, 1.6]);
    const toast = root.container.queryAll((n) => n.type === 'AnimatedView')[0];
    const style = Object.assign({}, ...toast.props.style.filter(Boolean));
    expect([style.flexDirection, style.paddingLeft === style.paddingRight]).toEqual(stacked ? ['column', true] : ['row', false]);
    // A stacked message row that still fills would collapse to no height.
    const row = toast.children[0] as any;
    expect(row.props.style.some((s: any) => s && s.flex === 1)).toBe(!stacked);
  } finally { await act(async () => { hideToast(); root.unmount(); }); }
});
