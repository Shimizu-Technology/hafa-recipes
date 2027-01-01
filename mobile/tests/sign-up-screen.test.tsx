import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ startSSOFlow: vi.fn(), create: vi.fn(), keyboard: { isVisible: vi.fn(() => false), dismiss: vi.fn(), addListener: vi.fn(() => ({ remove: vi.fn() })) } }));
function host(name: string) {
  return (props: Record<string, unknown>) => React.createElement(name, props, props.children as React.ReactNode);
}
vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() }, Keyboard: mocks.keyboard, KeyboardAvoidingView: host('KeyboardAvoidingView'), Platform: { OS: 'android' },
  ScrollView: host('ScrollView'), StyleSheet: { create: <T,>(styles: T) => styles }, TouchableOpacity: host('TouchableOpacity'), View: host('NativeView'),
  useWindowDimensions: () => ({ width: 375, height: 667, fontScale: 1 }),
}));
vi.mock('@clerk/expo', () => ({ useSSO: () => ({ startSSOFlow: mocks.startSSOFlow }), useClerk: () => ({}) }));
vi.mock('@clerk/expo/legacy', () => ({ useSignUp: () => ({ isLoaded: true, setActive: vi.fn(), signUp: { create: mocks.create } }) }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), Stack: { Screen: () => null }, Link: ({ children }: { children: React.ReactNode }) => children, useRouter: () => ({ back: vi.fn(), canGoBack: () => false, replace: vi.fn() }) }));
vi.mock('expo-apple-authentication', () => ({ AppleAuthenticationScope: { EMAIL: 0, FULL_NAME: 1 }, signInAsync: vi.fn() }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'nonce' }));
vi.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: vi.fn() }));
vi.mock('expo-linking', () => ({ createURL: (path: string) => `hafarecipes://${path}` }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, top: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Ionicons') }));
vi.mock('@/components/Themed', () => ({
  Button: ({ title, ...props }: { title: string }) => React.createElement('Button', { title, ...props }),
  Input: host('Input'), Text: host('Text'), View: host('ThemedView'),
  useColors: () => ({ border: '#ddd', error: '#c00', text: '#111', textMuted: '#666', textSecondary: '#444', tint: '#a43', hairline: '#eee', backgroundElevated: '#fff', actionText: '#a43' }),
}));
vi.mock('@/components/BrandMark', () => ({ BrandMark: host('BrandMark') }));
vi.mock('@/constants/Colors', () => ({
  layout: { margin: 20, underHeader: 16 },
  fontFamily: { semibold: 'DMSans-Semibold' }, fontSize: { xs: 10, sm: 12, md: 14, lg: 18, xl: 20, xxl: 24, xxxl: 32 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' }, radius: { md: 10, lg: 14, full: 999 }, spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/lib/accountAccess', () => ({ clerkErrorMessage: (_error: unknown, fallback: string) => fallback, isCancelledAppleSignIn: () => false }));
vi.mock('@/lib/accountOnboarding', () => ({ beginAccountOnboarding: vi.fn(), clearAccountOnboarding: vi.fn(), failAccountOnboarding: vi.fn() }));
vi.mock('@/lib/clerkMigration', () => ({ CLERK_ENVIRONMENT: 'development', getOrCreateInstallationId: vi.fn(), onboardProductionAccount: vi.fn() }));
vi.mock('@/lib/authNavigation', () => ({ authBackAccessibilityLabel: () => 'Back', leaveAuthScreen: vi.fn() }));

import SignUpScreen from '../app/(auth)/sign-up';

const kinds = (renderer: ReturnType<typeof createRoot>, button: string) => renderer.container.queryAll((node) =>
  typeof node.type === 'string' && (node.type === 'Input' || node.props.testID === 'oauth-error' ||
  (node.type === 'Button' && node.props.title === button) || (node.type === 'NativeView' && node.props.accessibilityRole === 'alert' && !node.props.testID) ||
  (node.type === 'TouchableOpacity' && node.props.onPress && String(node.props.children?.[1]?.props?.children ?? '').includes('Google'))))
  .map((node) => node.type === 'Input' ? 'field' : node.props.testID ? 'oauth-error' : node.type === 'Button' ? 'submit' : node.type === 'NativeView' ? 'error' : 'google');

describe('SignUpScreen (UI-07)', () => {
  it('shows a Google failure right under the Google button, above the email form', async () => {
    mocks.startSSOFlow.mockRejectedValue(new Error('cancelled'));
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(SignUpScreen)));
      const google = renderer.container.queryAll((node) => node.type === 'TouchableOpacity' && node.props.onPress &&
        String(node.props.children?.[1]?.props?.children ?? '').includes('Google'))[0];
      await act(async () => google.props.onPress());
      const order = kinds(renderer, 'Create Account');
      expect(order.slice(0, 3)).toEqual(['google', 'oauth-error', 'field']);
      expect(order).not.toContain('error');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('shows a form error below Create Account and lowers the keyboard to reveal it', async () => {
    mocks.keyboard.isVisible.mockReturnValue(true);
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(SignUpScreen)));
      const create = renderer.container.queryAll((node) => node.type === 'Button' && node.props.title === 'Create Account')[0];
      await act(async () => create.props.onPress());
      const order = kinds(renderer, 'Create Account');
      expect(order.slice(-2)).toEqual(['submit', 'error']);
      expect(mocks.keyboard.dismiss).toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); mocks.keyboard.isVisible.mockReturnValue(false); }
  });
  it('clears a Google failure when an email sign-up starts', async () => {
    mocks.startSSOFlow.mockRejectedValue(new Error('cancelled'));
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(SignUpScreen)));
      const google = renderer.container.queryAll((node) => node.type === 'TouchableOpacity' && node.props.onPress &&
        String(node.props.children?.[1]?.props?.children ?? '').includes('Google'))[0];
      await act(async () => google.props.onPress());
      expect(kinds(renderer, 'Create Account')).toContain('oauth-error');
      const create = renderer.container.queryAll((node) => node.type === 'Button' && node.props.title === 'Create Account')[0];
      await act(async () => create.props.onPress());
      expect(kinds(renderer, 'Create Account')).not.toContain('oauth-error');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('reveals the same form error again when it is submitted twice', async () => {
    mocks.keyboard.isVisible.mockReturnValue(true);
    mocks.keyboard.dismiss.mockClear();
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(SignUpScreen)));
      const create = () => renderer.container.queryAll((node) => node.type === 'Button' && node.props.title === 'Create Account')[0];
      await act(async () => create().props.onPress());
      expect(mocks.keyboard.dismiss).toHaveBeenCalledTimes(1);
      await act(async () => create().props.onPress());
      expect(mocks.keyboard.dismiss).toHaveBeenCalledTimes(2);
    } finally { await act(async () => renderer.unmount()); mocks.keyboard.isVisible.mockReturnValue(false); }
  });
});
