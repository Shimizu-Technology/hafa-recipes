import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ signedIn: true, query: {} as Record<string, unknown>, refetch: vi.fn(), back: vi.fn(), under: true, replace: vi.fn() }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', StyleSheet: { create: <T,>(styles: T) => styles }, TouchableOpacity: 'TouchableOpacity', View: 'View' }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ code: 'AB12CD34EF' }), useRouter: () => ({ replace: mocks.replace, back: mocks.back, canGoBack: () => mocks.under }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: mocks.signedIn }) }));
vi.mock('@/components/Icon', () => ({ default: 'Icon' }));
vi.mock('@/components/Themed', () => ({ Text: 'Text', View: 'View', useColors: () => ({}) }));
vi.mock('@/utils/haptics', () => ({ haptics: { success: vi.fn(), warning: vi.fn(), light: vi.fn() } }));
vi.mock('@/hooks/useGrocery', () => ({ useInvitePreview: () => ({ refetch: mocks.refetch, ...mocks.query }), useJoinGroceryList: () => ({ isPending: false, isError: false }) }));
import JoinGroceryListScreen from '../app/grocery/join/[code]';

let tree: ReactTestRenderer;
const open = async () => { await act(async () => { tree = create(<JoinGroceryListScreen />); }); };
const words = () => JSON.stringify(tree.toJSON());
beforeEach(() => { vi.clearAllMocks(); mocks.signedIn = true; mocks.query = {}; });
afterEach(async () => { await act(async () => tree.unmount()); });

it('offers Try again when the invite couldn’t be checked, and never calls a good one bad', async () => {
  mocks.query = { isError: true };
  await open();
  expect(words()).toContain('Couldn’t open this invite');
  expect(words()).not.toContain('has ended');
  await act(async () => tree.root.findByProps({ accessibilityLabel: 'Try again' }).props.onPress());
  expect(mocks.refetch).toHaveBeenCalledOnce();
});

it('says an invite has ended only when the server says so', async () => {
  mocks.query = { data: { is_valid: false } };
  await open();
  expect(words()).toContain('This invite has ended');
});

it('takes the invite along to sign-in, in place of this page', async () => {
  mocks.signedIn = false;
  await open();
  await act(async () => tree.root.findAllByType('TouchableOpacity' as React.ElementType)[0].props.onPress());
  expect(mocks.replace).toHaveBeenCalledWith({ pathname: '/(auth)/sign-in', params: { entry: 'join-AB12CD34EF' } });
});

it('Cancel goes to the grocery list when there is nothing to go back to', async () => {
  mocks.signedIn = false; mocks.under = false;
  await open();
  await act(async () => tree.root.findAllByType('TouchableOpacity' as React.ElementType)[1].props.onPress());
  expect(mocks.back).not.toHaveBeenCalled();
  expect(mocks.replace).toHaveBeenCalledWith('/(tabs)/grocery');
});
