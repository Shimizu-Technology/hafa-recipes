import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

// The real React Query client and offline recipe authority; only Clerk, the API and native modules are stand-ins.
const mocks = vi.hoisted(() => ({
  getRecipeCount: vi.fn(),
  idle: { status: 'idle' as const },
  rememberOwner: vi.fn(async () => undefined),
}));

function host(name: string) {
  return (props: Record<string, unknown>) =>
    React.createElement(name, props, props.children as React.ReactNode);
}

vi.mock('@react-native-async-storage/async-storage', () => {
  const data = new Map<string, string>();
  return { default: {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => { data.set(key, value); },
    getAllKeys: async () => [...data.keys()],
    multiRemove: async (keys: string[]) => keys.forEach((key) => data.delete(key)),
  } };
});
vi.mock('react-native', () => ({
  ActivityIndicator: host('ActivityIndicator'),
  Alert: { alert: vi.fn() },
  StyleSheet: { create: <T,>(styles: T) => styles },
  TouchableOpacity: host('TouchableOpacity'),
  View: host('NativeView'),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Ionicons') }));
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: vi.fn() }));
// A password sign-in: Clerk publishes the session once and doesn't update again until its next token refresh.
vi.mock('@clerk/expo', () => {
  const auth = { getToken: vi.fn(), isLoaded: true, isSignedIn: true, sessionId: 'sess_new', userId: 'user_new' };
  const user = { externalAccounts: [], passwordEnabled: true };
  return {
    useAuth: () => auth,
    useClerk: () => ({ signOut: vi.fn() }),
    useUser: () => ({ isLoaded: true, user }),
  };
});
vi.mock('@/components/BrandMark', () => ({ BrandMark: host('BrandMark') }));
vi.mock('@/components/Themed', () => ({
  Button: ({ title, ...props }: { title: string }) => React.createElement('Button', { title, ...props }),
  Input: host('Input'),
  Text: host('Text'),
  View: host('ThemedView'),
  useColors: () => ({}),
}));
vi.mock('@/constants/Colors', () => ({ fontFamily: {}, fontSize: {}, radius: {}, spacing: {} }));
vi.mock('@/hooks/useRecipes', async () => {
  const { scopedRecipeKey } = await import('@/lib/recipeQueryScope');
  return { recipeKeys: { count: (sourceType?: string) => scopedRecipeKey(['recipes', 'count', sourceType]) } };
});
vi.mock('@/lib/accountOnboarding', () => ({
  beginAccountOnboarding: vi.fn(),
  clearAccountOnboarding: vi.fn(),
  clearVerifiedAccountOwner: vi.fn(),
  failAccountOnboarding: vi.fn(),
  getAccountOnboardingState: () => mocks.idle,
  hasVerifiedAccountOwner: vi.fn(async () => false),
  rememberVerifiedAccountOwner: mocks.rememberOwner,
  restoreAccountOnboarding: vi.fn(async () => undefined),
  subscribeToAccountOnboarding: () => () => undefined,
}));
vi.mock('@/lib/api', () => ({ api: { getRecipeCount: mocks.getRecipeCount, setTokenGetter: vi.fn() } }));
vi.mock('@/lib/clerkMigration', () => ({
  CLERK_ENVIRONMENT: 'production',
  getOrCreateInstallationId: vi.fn(),
  markMigrationSignedOut: vi.fn(),
  onboardProductionAccount: vi.fn(),
}));
vi.mock('@/lib/groceryWidget', () => ({ clearGroceryWidgetSession: vi.fn(async () => {}) }));
vi.mock('@/lib/offlineStorage', () => ({ clearAllOfflineGroceryData: vi.fn() }));
vi.mock('@/lib/signInFallback', () => ({ forgetSignedIn: vi.fn() }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { clearAll: vi.fn() } }));
vi.mock('@/lib/sentry', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/socialAuthentication', () => ({ inspectOAuthCallback: vi.fn(), MOBILE_OAUTH_CALLBACK_URL: 'x://cb' }));

import { offlineRecipes } from '@/lib/offlineRecipes';
import { shouldRetryAccountRequest } from '@/lib/accountAccess';
import { bindRecipeQueryClient } from '@/lib/recipeQueryScope';
import { AccountAccessGate } from './AccountAccessGate';

// React Query publishes results on a timer, so let one pass along with the promise chains.
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

type Answer = { resolve: (value: { count: number }) => void; reject: (error: unknown) => void };
let renderer: ReturnType<typeof createRoot> | null = null;
let answers: Answer[] = [];

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = null;
  mocks.getRecipeCount.mockReset();
  mocks.rememberOwner.mockClear();
});

/** A fresh install right after a password sign-in: the subject is bound and no owner is known yet. */
async function signIn() {
  answers = [];
  mocks.getRecipeCount.mockImplementation(() => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryAccountRequest, networkMode: 'always' } } });
  bindRecipeQueryClient(client);
  await offlineRecipes.bindSubject(null);
  // AuthTokenSync binds the new subject before the gate mounts.
  await offlineRecipes.bindSubject('user_new');
  renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    renderer!.render(React.createElement(QueryClientProvider, { client },
      React.createElement(AccountAccessGate, null, React.createElement('PrivateRecipes'))));
    await settle();
  });
}

/** /me/identity answers: its first owner on this phone retires every recipe query, in flight or not. */
const identityAnswers = () => act(async () => {
  await offlineRecipes.verify('user_new', 'owner_durable');
  await settle();
});
const answer = (from: number, settleWith: (pending: Answer) => void, to?: number) => act(async () => {
  answers.slice(from, to).forEach(settleWith);
  await settle();
});
const library = () => renderer!.container.queryAll((node) => node.type === 'PrivateRecipes');
const showing = (text: string) => renderer!.container.queryAll(
  (node) => node.type === 'Text' && node.props.children === text,
).length > 0;

it('opens the library once the account check answers, even when /me/identity retires the first check (Dec 12, ~45 s wait)', async () => {
  await signIn();
  expect(mocks.getRecipeCount).toHaveBeenCalledTimes(1);
  expect(showing('Preparing your recipe library')).toBe(true);

  // The first check is still in flight when its scope is retired; its late answer belongs to the retired owner.
  await identityAnswers();
  await answer(0, ({ resolve }) => resolve({ count: 0 }), 1);

  // No Clerk update arrives here. The gate asks again under the new owner by itself, and still waits for that answer.
  expect(mocks.getRecipeCount.mock.calls.length).toBeGreaterThan(1);
  expect(library()).toHaveLength(0);
  expect(showing('Preparing your recipe library')).toBe(true);
  await answer(1, ({ resolve }) => resolve({ count: 0 }));
  expect(library()).toHaveLength(1);
  expect(mocks.rememberOwner).toHaveBeenCalledWith('sess_new', 'user_new');
});

it('keeps the open library mounted while the new owner is checked again', async () => {
  await signIn();
  await answer(0, ({ resolve }) => resolve({ count: 0 }));
  const opened = library()[0];
  expect(opened).toBeDefined();

  await identityAnswers();
  expect(mocks.getRecipeCount.mock.calls.length).toBeGreaterThan(1);
  expect(showing('Preparing your recipe library')).toBe(false);
  expect(library()[0]).toBe(opened);
  await answer(1, ({ resolve }) => resolve({ count: 0 }));
  expect(library()[0]).toBe(opened);
});

it('still closes the library when the new owner’s check is refused', async () => {
  await signIn();
  await answer(0, ({ resolve }) => resolve({ count: 0 }));
  expect(library()).toHaveLength(1);

  await identityAnswers();
  await answer(1, ({ reject }) => reject({ response: { status: 401, data: { detail: 'Invalid token' } } }));
  expect(library()).toHaveLength(0);
  expect(showing('Your recipe library needs reconnecting')).toBe(true);
});
