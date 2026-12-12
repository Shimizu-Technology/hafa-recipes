import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

// The real React Query client and offline recipe authority; only Clerk, the API and native modules are stand-ins.
const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  auth: {} as { isLoaded: boolean; isSignedIn: boolean; sessionId: string | null; userId: string | null },
  getRecipeCount: vi.fn(),
  failVerifiedWrites: false,
  mounts: { count: 0 },
  readsHeld: undefined as Promise<void> | undefined,
  secure: new Map<string, string>(),
  signOut: vi.fn(),
  user: {} as { externalAccounts: unknown[]; passwordEnabled: boolean; updatePassword: ReturnType<typeof vi.fn> },
}));
const VERIFIED = 'hafa.account-access.verified-owner.v1';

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
// The real account onboarding and verified-owner store, over an in-memory keychain.
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: vi.fn(async (key: string) => { await mocks.readsHeld; return mocks.secure.get(key) ?? null; }),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    if (mocks.failVerifiedWrites && key === 'hafa.account-access.verified-owner.v1') throw new Error('keychain locked');
    mocks.secure.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => { mocks.secure.delete(key); }),
}));
vi.mock('react-native', () => ({
  ActivityIndicator: host('ActivityIndicator'),
  Alert: { alert: mocks.alert },
  StyleSheet: { create: <T,>(styles: T) => styles },
  TouchableOpacity: host('TouchableOpacity'),
  View: host('NativeView'),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Ionicons') }));
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: vi.fn() }));
// A password sign-in: Clerk publishes the session and doesn't update again until its next token refresh.
vi.mock('@clerk/expo', () => {
  const getToken = vi.fn();
  return {
    useAuth: () => ({ ...mocks.auth, getToken }),
    useClerk: () => ({ signOut: mocks.signOut }),
    useUser: () => ({ isLoaded: true, user: mocks.user }),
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
vi.mock('@/lib/api', () => ({ api: { getRecipeCount: mocks.getRecipeCount, setTokenGetter: vi.fn() } }));
vi.mock('@/lib/clerkMigration', () => ({
  CLERK_ENVIRONMENT: 'production',
  getOrCreateInstallationId: vi.fn(),
  markMigrationSignedOut: vi.fn(async () => undefined),
  onboardProductionAccount: vi.fn(),
}));
vi.mock('@/lib/groceryWidget', () => ({ clearGroceryWidgetSession: vi.fn(async () => {}) }));
// As in production, clearing offline data retires the recipe owner too.
vi.mock('@/lib/offlineStorage', async () => {
  const { offlineRecipes } = await import('@/lib/offlineRecipes');
  return { clearAllOfflineGroceryData: vi.fn(() => offlineRecipes.clear()) };
});
vi.mock('@/lib/signInFallback', () => ({ forgetSignedIn: vi.fn(async () => undefined) }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { clearAll: vi.fn(async () => undefined) } }));
vi.mock('@/lib/sentry', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/socialAuthentication', () => ({ inspectOAuthCallback: vi.fn(), MOBILE_OAUTH_CALLBACK_URL: 'x://cb' }));

import { offlineRecipes } from '@/lib/offlineRecipes';
import { clearAccountOnboarding, clearVerifiedAccountOwner } from '@/lib/accountOnboarding';
import { shouldRetryAccountRequest } from '@/lib/accountAccess';
import { bindRecipeQueryClient, scopedRecipeKey } from '@/lib/recipeQueryScope';
import { AccountAccessGate } from './AccountAccessGate';

// React Query publishes results on a timer, so let one pass along with the promise chains.
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

type Answer = { resolve: (value: { count: number }) => void; reject: (error: unknown) => void; settled: boolean };
let renderer: ReturnType<typeof createRoot> | null = null;
let client: QueryClient;
let answers: Answer[] = [];

/** Private screens; counts every mount so a remount mid sign-out can't hide between polls. */
function PrivateRecipes() {
  React.useEffect(() => { mocks.mounts.count += 1; }, []);
  return React.createElement('PrivateRecipes');
}
const tree = () => React.createElement(QueryClientProvider, { client },
  React.createElement(AccountAccessGate, null, React.createElement(PrivateRecipes)));

// A signed-out session is never verified again (#1094), so each test signs in with its own.
let runs = 0, session = '';
beforeEach(async () => {
  session = `sess_new_${++runs}`;
  Object.assign(mocks.auth, { isLoaded: true, isSignedIn: true, sessionId: session, userId: 'user_new' });
  mocks.user = { externalAccounts: [], passwordEnabled: true, updatePassword: vi.fn() };
  mocks.mounts.count = 0;
  mocks.failVerifiedWrites = false;
  mocks.readsHeld = undefined;
  mocks.alert.mockReset();
  mocks.signOut.mockReset().mockResolvedValue(undefined);
  await clearAccountOnboarding();
  await clearVerifiedAccountOwner();
  mocks.secure.clear();
});
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = null;
  mocks.getRecipeCount.mockReset();
});

/** A fresh install right after a password sign-in: the subject is bound and no owner is known yet. */
async function signIn(prefill?: (cache: QueryClient) => void) {
  answers = [];
  mocks.getRecipeCount.mockImplementation(() => new Promise((resolve, reject) => {
    const answer: Answer = {
      resolve: (value) => { answer.settled = true; resolve(value); },
      reject: (error) => { answer.settled = true; reject(error); },
      settled: false,
    };
    answers.push(answer);
  }));
  client = new QueryClient({ defaultOptions: { queries: {
    retry: shouldRetryAccountRequest, retryDelay: 0, networkMode: 'always',
  } } });
  bindRecipeQueryClient(client);
  await offlineRecipes.bindSubject(null);
  // AuthTokenSync binds the new subject before the gate mounts.
  await offlineRecipes.bindSubject('user_new');
  prefill?.(client);
  renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    renderer!.render(tree());
    await settle();
  });
}

const rerender = (auth: Partial<typeof mocks.auth> = {}) => act(async () => {
  Object.assign(mocks.auth, auth);
  renderer!.render(tree());
  await settle();
});
/** /me/identity answers: its first owner on this phone retires every recipe query, in flight or not. */
const identityAnswers = (owner = 'owner_durable') => act(async () => {
  await offlineRecipes.verify('user_new', owner);
  await settle();
});
const answer = (from: number, settleWith: (pending: Answer) => void, to?: number) => act(async () => {
  answers.slice(from, to).forEach(settleWith);
  await settle();
});
/** Settle every open check, including the retries React Query starts for retryable errors. */
const answerOpen = (settleWith: (pending: Answer) => void) => act(async () => {
  for (let round = 0; round < 5; round += 1) {
    answers.filter((open) => !open.settled).forEach(settleWith);
    await settle();
  }
});
const pending = () => answers.filter((open) => !open.settled).length;
const succeed = ({ resolve }: Answer) => resolve({ count: 0 });
const networkError = ({ reject }: Answer) => reject(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
const refuse = (status: number) => ({ reject }: Answer) => reject({ response: { status, data: { detail: 'Refused' } } });
const library = () => renderer!.container.queryAll((node) => node.type === 'PrivateRecipes');
const showing = (text: string) => renderer!.container.queryAll(
  (node) => node.type === 'Text' && node.props.children === text,
).length > 0;
const button = (title: string) => renderer!.container.queryAll(
  (node) => node.type === 'Button' && node.props.title === title,
)[0];

/** The fast path: the first check answers before /me/identity, then the bootstrap re-check is in flight. */
async function openThenBootstrap() {
  await signIn();
  await answer(0, succeed);
  expect(library()).toHaveLength(1);
  await identityAnswers();
  expect(pending()).toBeGreaterThan(0);
}
const preparing = () => showing('Preparing your recipe library');

it('opens the library once the account check answers, even when /me/identity retires the first check (Dec 12, ~45 s wait)', async () => {
  await signIn();
  expect(mocks.getRecipeCount).toHaveBeenCalledTimes(1);
  expect(preparing()).toBe(true);

  // The first check is still in flight when its scope is retired; its late answer belongs to the retired owner.
  await identityAnswers();
  await answer(0, succeed, 1);

  // No Clerk update arrives here. The gate asks again under the new owner by itself, and still waits for that answer.
  expect(mocks.getRecipeCount.mock.calls.length).toBeGreaterThan(1);
  expect(library()).toHaveLength(0);
  expect(preparing()).toBe(true);
  await answer(1, succeed);
  expect(library()).toHaveLength(1);
  expect(mocks.secure.get(VERIFIED)).toBe(JSON.stringify({ sessionId: session, userId: 'user_new' }));
});

it('waits for the final owner’s answer, not the intermediate re-check', async () => {
  await signIn();
  await identityAnswers();
  // 0: the retired first check, 1: the re-check before the owner was saved, 2: the re-check under the saved owner.
  expect(answers).toHaveLength(3);
  await answer(0, succeed, 2);
  expect(library()).toHaveLength(0);
  expect(preparing()).toBe(true);
  await answer(2, succeed);
  expect(library()).toHaveLength(1);
});

it('fails closed on the fast path: private screens unmount for the bootstrap re-check and reopen when it answers', async () => {
  await openThenBootstrap();
  expect(library()).toHaveLength(0);
  expect(preparing()).toBe(true);
  await answerOpen(succeed);
  expect(library()).toHaveLength(1);
});

it('still closes the library when the new owner’s check is refused', async () => {
  await openThenBootstrap();
  await answerOpen(refuse(401));
  expect(library()).toHaveLength(0);
  expect(showing('Your recipe library needs reconnecting')).toBe(true);
});

describe('a recipe-owner clear before any owner was recorded', () => {
  it('closes for a /me/identity refusal (its 401/403/409/410 clears offline recipes)', async () => {
    await signIn();
    await answer(0, succeed);
    expect(library()).toHaveLength(1);

    await act(async () => { await offlineRecipes.clear(); await settle(); });
    expect(library()).toHaveLength(0);
    expect(preparing()).toBe(true);
    await answerOpen(refuse(401));
    expect(library()).toHaveLength(0);
    expect(showing('Your recipe library needs reconnecting')).toBe(true);
  });

  it('closes during a Settings sign-out, which clears offline data before Clerk signs out', async () => {
    await signIn();
    await answer(0, succeed);
    const mounted = mocks.mounts.count;

    await act(async () => { await offlineRecipes.clear(); await settle(); });
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);
    await rerender({ isSignedIn: false, sessionId: null, userId: null });
    expect(preparing()).toBe(false);
  });
});

describe('another session’s or user’s answer never opens the gate', () => {
  it('a direct sess_1 → sess_2 switch ignores the cached sess_1 answer', async () => {
    await signIn();
    await answer(0, succeed);
    expect(library()).toHaveLength(1);

    await rerender({ sessionId: `${session}_2` });
    expect(library()).toHaveLength(0);
    expect(pending()).toBe(1);
    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });

  it('a direct sess_1 → sess_2 switch ignores a late sess_1 answer', async () => {
    await signIn();
    await rerender({ sessionId: `${session}_2` });
    expect(answers).toHaveLength(2);
    await answer(0, succeed, 1);
    expect(library()).toHaveLength(0);
    expect(preparing()).toBe(true);
    await answer(1, succeed);
    expect(library()).toHaveLength(1);
  });

  it('a different user under the same session waits for its own check', async () => {
    await signIn();
    await answer(0, succeed);
    await rerender({ userId: 'user_other' });
    expect(library()).toHaveLength(0);
    expect(pending()).toBe(1);
    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });

  it('a missing session id stays closed, even with a successful count already cached', async () => {
    mocks.auth.sessionId = null;
    await signIn((cache) => {
      const count = scopedRecipeKey(['recipes', 'count', undefined]);
      cache.setQueryData(count, { count: 0 });
      cache.setQueryData([...count, null], { count: 0 });
    });
    expect(library()).toHaveLength(0);
    expect(preparing()).toBe(true);
    expect(answers).toHaveLength(0);
  });
});

describe('a refused re-check keeps private screens closed', () => {
  it.each([401, 403, 409])('%i, then Try Again held pending: closed until it succeeds', async (status) => {
    await openThenBootstrap();
    await answerOpen(refuse(status));
    expect(library()).toHaveLength(0);
    const mounted = mocks.mounts.count;

    await act(async () => { button('Try Again').props.onPress(); await settle(); });
    expect(pending()).toBe(1);
    expect(library()).toHaveLength(0);
    expect(preparing()).toBe(true);
    expect(mocks.mounts.count).toBe(mounted);

    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });

  it.each([401, 403, 409])('%i, then the recipe owner is cleared: closed until a check succeeds', async (status) => {
    await openThenBootstrap();
    await answerOpen(refuse(status));
    const mounted = mocks.mounts.count;

    await act(async () => { await offlineRecipes.clear(); await settle(); });
    expect(pending()).toBeGreaterThan(0);
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);

    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });
});

describe('signing out from the refusal screen', () => {
  async function signOutFromRefusal() {
    await openThenBootstrap();
    await answerOpen(refuse(401));
    const mounted = mocks.mounts.count;
    await act(async () => { button('Sign Out').props.onPress(); });
    const [, , buttons] = mocks.alert.mock.calls.at(-1)!;
    await act(async () => {
      buttons.find((choice: { text: string }) => choice.text === 'Sign Out Anyway').onPress();
      await settle();
    });
    return mounted;
  }

  it('never remounts private screens while a slow sign-out runs', async () => {
    mocks.signOut.mockReturnValue(new Promise(() => undefined));
    const mounted = await signOutFromRefusal();
    expect(mocks.signOut).toHaveBeenCalled();
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);
  });

  it('never remounts private screens when sign-out fails, and opens only after a new check succeeds', async () => {
    mocks.signOut.mockRejectedValue(new Error('offline'));
    const mounted = await signOutFromRefusal();
    expect(mocks.alert).toHaveBeenLastCalledWith('Could Not Sign Out', 'offline');
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);

    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });
});

it('closes for a mid-session owner change until the new owner’s check succeeds', async () => {
  await openThenBootstrap();
  await answerOpen(succeed);
  expect(library()).toHaveLength(1);

  await identityAnswers('owner_other');
  expect(pending()).toBeGreaterThan(0);
  expect(library()).toHaveLength(0);
  expect(preparing()).toBe(true);
  await answerOpen(succeed);
  expect(library()).toHaveLength(1);
});

describe('a network error on the re-check', () => {
  it('closes to the offline message when this owner was never verified', async () => {
    mocks.failVerifiedWrites = true;
    await openThenBootstrap();
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(showing('We couldn’t reach your recipes')).toBe(true);
  });

  it('stays open offline for the verified owner', async () => {
    await openThenBootstrap();
    await answerOpen(networkError);
    expect(library()).toHaveLength(1);
  });
});

it('signing out while the re-check is in flight leaves the gate neither stuck closed nor open for the next session', async () => {
  await openThenBootstrap();
  // AuthTokenSync clears the query cache at the sign-out boundary.
  await act(async () => { client.clear(); });
  await rerender({ isSignedIn: false, sessionId: null, userId: null });
  expect(preparing()).toBe(false);
  await answerOpen(succeed);

  await rerender({ isSignedIn: true, sessionId: `${session}_3`, userId: 'user_new' });
  expect(pending()).toBe(1);
  expect(library()).toHaveLength(0);
  expect(preparing()).toBe(true);
  await answerOpen(succeed);
  expect(library()).toHaveLength(1);
});

describe('offline access ends on every way out', () => {
  /** Signed in, verified for offline access, past the bootstrap re-check, and open. */
  async function openVerified() {
    await openThenBootstrap();
    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
    expect(mocks.secure.has(VERIFIED)).toBe(true);
  }
  /** A refusal on a later check of this owner. */
  async function refuseRecheck(status: number) {
    await identityAnswers('owner_other');
    await answerOpen(refuse(status));
    expect(library()).toHaveLength(0);
  }
  async function relaunch() {
    await act(async () => renderer!.unmount());
    client = new QueryClient({ defaultOptions: { queries: {
      retry: shouldRetryAccountRequest, retryDelay: 0, networkMode: 'always',
    } } });
    bindRecipeQueryClient(client);
    renderer = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => { renderer!.render(tree()); await settle(); });
  }

  it('a Settings sign-out offline keeps private screens closed', async () => {
    await openVerified();
    const mounted = mocks.mounts.count;
    // Settings ends offline access, then clears offline data while Clerk is still signed in.
    await act(async () => {
      void clearVerifiedAccountOwner();
      await offlineRecipes.clear();
      await settle();
    });
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);
  });

  it('signing out from the refusal screen offline, with sign-out failing, keeps private screens closed', async () => {
    mocks.signOut.mockRejectedValue(new Error('offline'));
    await openVerified();
    await refuseRecheck(401);
    const mounted = mocks.mounts.count;
    await act(async () => { button('Sign Out').props.onPress(); });
    const [, , buttons] = mocks.alert.mock.calls.at(-1)!;
    await act(async () => {
      buttons.find((choice: { text: string }) => choice.text === 'Sign Out Anyway').onPress();
      await settle();
    });
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(mocks.mounts.count).toBe(mounted);
  });

  it.each([401, 403, 409])('%i, then Try Again offline: stays closed', async (status) => {
    await openVerified();
    await refuseRecheck(status);
    await act(async () => { button('Try Again').props.onPress(); await settle(); });
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(showing('We couldn’t reach your recipes')).toBe(true);
  });

  it.each([401, 403, 409])('%i, then an offline relaunch: stays closed and the keychain entry is gone', async (status) => {
    await openVerified();
    await refuseRecheck(status);
    await relaunch();
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(mocks.secure.has(VERIFIED)).toBe(false);
  });

  it('a /me/identity refusal, then offline: stays closed', async () => {
    await openVerified();
    // What api.getCurrentUserIdentity does for a 401, 403, 409 or 410 (covered against api.ts in its own test).
    await act(async () => {
      const revoked = clearVerifiedAccountOwner();
      await offlineRecipes.clear();
      await revoked;
      await settle();
    });
    await answerOpen(networkError);
    expect(library()).toHaveLength(0);
    expect(mocks.secure.has(VERIFIED)).toBe(false);
  });
});

describe('a different user under the same session starts from nothing', () => {
  it('waits for its own restore before any check', async () => {
    await signIn();
    await answer(0, succeed);
    expect(library()).toHaveLength(1);
    let release!: () => void;
    mocks.readsHeld = new Promise<void>((resolve) => { release = resolve; });
    const asked = answers.length;

    await rerender({ userId: 'user_other' });
    expect(answers).toHaveLength(asked);
    expect(library()).toHaveLength(0);
    expect(preparing()).toBe(true);

    await act(async () => { release(); mocks.readsHeld = undefined; await settle(); });
    expect(answers).toHaveLength(asked + 1);
    await answerOpen(succeed);
    expect(library()).toHaveLength(1);
  });

  it('doesn’t inherit the security step another user completed', async () => {
    mocks.user.passwordEnabled = false;
    mocks.user.updatePassword.mockResolvedValue({ passwordEnabled: true });
    await signIn();
    await answer(0, succeed);
    expect(showing('Keep your recipes within reach')).toBe(true);
    const input = (placeholder: string) => renderer!.container.queryAll(
      (node) => node.type === 'Input' && node.props.placeholder === placeholder,
    )[0];
    await act(async () => {
      input('At least 8 characters').props.onChangeText('durable-password');
      input('Enter it again').props.onChangeText('durable-password');
    });
    await act(async () => { await button('Save password and open my recipes').props.onPress(); await settle(); });
    expect(library()).toHaveLength(1);

    await rerender({ userId: 'user_other' });
    await answerOpen(succeed);
    expect(library()).toHaveLength(0);
    expect(showing('Keep your recipes within reach')).toBe(true);
  });
});
