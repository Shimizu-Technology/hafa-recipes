import React from 'react';
// @ts-ignore -- Node types are not part of the app tsconfig; this runs only under Vitest.
import { createHash } from 'node:crypto';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The root screen when sign-in (Clerk) never loads (Dec 10): no endless loading screen.
const f = vi.hoisted(() => ({
  loaded: false, user: null as string | null, secrets: new Map<string, string>(), storage: new Map<string, string>(),
  secretOptions: new Map<string, unknown>(),
  // @clerk/react's IsomorphicClerk.getOrCreateInstance(): one shared instance, made (and loaded) only when there's none.
  // A provider's effect cleanup lets go of it, after any provider rendered in the same commit has been handed it.
  loads: 0, status: 'error', instance: null as object | null,
  appState: (_status: string) => {}, network: (_state: { isConnected: boolean }) => {},
  reachable: false,
}));
vi.mock('@clerk/expo', () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => {
    // Taken once, on the first render; a later render (or a provider beside it) never makes another.
    const own = React.useRef<object | null>(null);
    if (!own.current) own.current = f.instance ?? (f.loads++, f.instance = {});
    React.useEffect(() => () => { if (f.instance === own.current) f.instance = null; }, []);
    return children;
  },
  useClerk: () => ({ status: f.loaded ? 'ready' : f.status }),
  useAuth: () => f.loaded
    ? { isLoaded: true, isSignedIn: !!f.user, userId: f.user, sessionId: f.user && `session-${f.user}` }
    : { isLoaded: false },
  useUser: () => ({ user: null }),
}));
vi.mock('react-native', () => {
  const host = (name: string) => (props: { children?: React.ReactNode }) => React.createElement(name, props, props.children);
  return {
    View: host('NativeView'), ScrollView: host('RCTScrollView'), TouchableOpacity: host('TouchableOpacity'), Text: host('Text'),
    StyleSheet: { create: <T,>(styles: T) => styles }, Platform: { OS: 'ios' }, useColorScheme: () => 'light',
    AppState: { currentState: 'active', addEventListener: (_event: string, changed: (status: string) => void) => {
      f.appState = changed;
      return { remove() {} };
    } },
  };
});
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: (changed: typeof f.network) => {
  f.network = changed;
  changed({ isConnected: true });
  return () => {};
} } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => f.storage.get(key) ?? null,
  setItem: async (key: string, value: string) => { f.storage.set(key, value); },
  removeItem: async (key: string) => { f.storage.delete(key); },
  multiSet: async (rows: [string, string][]) => { rows.forEach(([key, value]) => f.storage.set(key, value)); },
  multiRemove: async (keys: string[]) => { keys.forEach((key) => f.storage.delete(key)); },
  getAllKeys: async () => [...f.storage.keys()],
} }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => f.secrets.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => { f.secrets.set(key, value); f.secretOptions.set(key, options); },
  deleteItemAsync: async (key: string) => { f.secrets.delete(key); },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, value: string) => createHash('sha256').update(value).digest('hex'),
  randomUUID: () => 'synthetic-id',
}));
vi.mock('@/components/Themed', () => ({
  Button: 'Button', Text: 'Text', TextScaleContext: React.createContext(1),
  useColors: () => ({ text: 'ink', textSecondary: 'muted', background: 'cream', backgroundElevated: 'white' }),
}));
vi.mock('@/hooks/useTextSize', () => ({ useTextSize: () => ({ scale: 1 }) }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { clearAll: async () => {} } }));
vi.mock('expo-router/react-navigation', () => ({ DarkTheme: { colors: {} }, DefaultTheme: { colors: {} }, ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@tanstack/react-query', () => ({ QueryClientProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('expo-font', () => ({ useFonts: () => [true, null] }));
vi.mock('@expo-google-fonts/figtree/400Regular', () => ({ Figtree_400Regular: 1 }));
vi.mock('@expo-google-fonts/figtree/500Medium', () => ({ Figtree_500Medium: 1 }));
vi.mock('@expo-google-fonts/figtree/600SemiBold', () => ({ Figtree_600SemiBold: 1 }));
vi.mock('@expo-google-fonts/figtree/700Bold', () => ({ Figtree_700Bold: 1 }));
vi.mock('@expo-google-fonts/figtree/400Regular_Italic', () => ({ Figtree_400Regular_Italic: 1 }));
vi.mock('@expo-google-fonts/fraunces/500Medium', () => ({ Fraunces_500Medium: 1 }));
vi.mock('expo-router', () => ({ Stack: Object.assign(() => null, { Screen: () => null }), ErrorBoundary: () => null }));
vi.mock('@/components/UsageAnalyticsScreenTracker', () => ({ UsageAnalyticsScreenTracker: () => null }));
vi.mock('expo-splash-screen', () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
vi.mock('react-native-reanimated', () => ({}));
vi.mock('expo-share-intent', () => ({ ShareIntentProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/TabChrome', () => ({ AccountHeaderButton: () => null }));
vi.mock('@/components/ImportCloseButton', () => ({ ImportCloseButton: () => null }));
vi.mock('@/components/chrome/HeaderButton', () => ({ headerLeftOptions: () => ({}), headerRightOptions: () => ({}) }));
vi.mock('@/components/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/contexts/ThemeContext', () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/contexts/TimerContext', () => ({ TimerProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/contexts/ExtractionContext', () => ({ ExtractionProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/queryClient', () => ({ queryClient: {} }));
vi.mock('@/lib/auth', () => ({ tokenCache: undefined, getRecipesApiToken: vi.fn(),
  // pk_test_ + base64("clerk.example.test$")
  CLERK_PUBLISHABLE_KEY: 'pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==' }));
vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/components/Skeleton', () => ({ AppLoadingSkeleton: 'AppLoadingSkeleton' }));
vi.mock('@/components/OfflineBanner', () => ({ OfflineBanner: () => null }));
vi.mock('@/components/EnvironmentBanner', () => ({ EnvironmentBanner: () => null }));
vi.mock('@/components/FloatingTimerOverlay', () => ({ FloatingTimerOverlay: () => null }));
vi.mock('@/components/CookTimerDoneNotice', () => ({ CookTimerDoneNotice: () => null }));
vi.mock('@/components/Toast', () => ({ ToastHost: () => null }));
vi.mock('@/components/AuthProtection', () => ({ AuthProtection: ({ children }: { children: React.ReactNode }) => children }));
// The signed-in app, as far as this test goes: what's under the gate once Clerk has loaded.
vi.mock('@/components/ClerkMigrationBridge', () => ({ ClerkMigrationBridge: () => React.createElement('App') }));
vi.mock('@/components/AccountAccessGate', () => ({ AccountAccessGate: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/GroceryWidgetCoordinator', () => ({ GroceryWidgetCoordinator: () => null }));
vi.mock('@/lib/groceryWidget', () => ({ bindGroceryWidgetIdentity: async () => {} }));
vi.mock('@/lib/sentry', () => ({ initSentry: () => {}, setSentryUser: () => {}, addBreadcrumb: () => {}, captureError: () => {},
  withSentry: <T,>(component: T) => component }));
vi.mock('@/hooks/useShareIntent', () => ({ useHandleShareIntent: () => {} }));

import RootLayout from '../app/_layout';
import { SignInUnreachable } from '@/components/SignInUnreachable';
import { bindOfflineGroceryIdentity, cacheGrocerySnapshot, addToSyncQueue, getGroceryStorageLease, getPendingSyncQueue, applyLocalGroceryMutation } from '@/lib/offlineStorage';
import { offlineRecipes } from '@/lib/offlineRecipes';
import { createSignedInRecord, forgetSignedIn, readOfflineShelf, signInWaitMs } from '@/lib/signInFallback';
import type { GrocerySnapshot, Recipe } from '@/types/recipe';

const instance = 'pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==';
const record = createSignedInRecord({
  getItemAsync: async (key) => f.secrets.get(key) ?? null,
  setItemAsync: async (key, value) => { f.secrets.set(key, value); },
  deleteItemAsync: async (key) => { f.secrets.delete(key); },
}, instance);
let view: ReactTestRenderer | undefined;
const texts = () => JSON.stringify(view!.toJSON());
const checks = () => vi.mocked(fetch).mock.calls.length;
async function cameBack() {
  await act(async () => { f.appState('active'); await vi.advanceTimersByTimeAsync(1); });
}
const button = (title: string) => view!.root.findAll((node) => String(node.type) === 'Button' && node.props.title === title)[0];
async function open() {
  await act(async () => { view = create(<RootLayout />); });
}
async function wait(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
const recipe = (id: string, title: string) => ({ id, is_owner: true, extracted: { title, components: [],
  ingredients: [{ quantity: '2', unit: 'cups', name: 'rice' }], steps: ['Rinse the rice.'] } }) as unknown as Recipe;
const snapshot = (items: string[]): GrocerySnapshot => ({
  account_scope_id: 'scope-app-first', server_time: '', total: items.length, checked: 0, unchecked: items.length,
  list: { id: 'list-1', name: 'Groceries', is_shared: false, members: [], revision: 1, created_at: '', updated_at: '' },
  items: items.map((name, index) => ({ id: `item-${index}`, name, quantity: null, unit: null, notes: null, checked: false,
    recipe_id: null, recipe_title: null, added_by_name: null, created_at: `2026-12-0${index + 1}`, updated_at: '' })),
});
/** As the app leaves the phone after a session online as `user`: kept recipes, the grocery list, a change still queued. */
async function signedInHereBefore(user = 'first') {
  await record.save(user, `session-${user}`);
  await offlineRecipes.bindSubject(user);
  await offlineRecipes.verify(user, `app-${user}`);
  const lease = offlineRecipes.lease(user)!;
  offlineRecipes.markSaved(lease, 'r1', true);
  await offlineRecipes.observe(lease, recipe('r1', 'Chicken kelaguen'));
  await bindOfflineGroceryIdentity(user);
  const grocery = getGroceryStorageLease();
  await cacheGrocerySnapshot(snapshot(['Lemons']), grocery);
  const add = { mutation_id: 'queued-onions', operation: 'add' as const, list_id: 'list-1', item_id: 'onions', item: { name: 'Onions' } };
  await applyLocalGroceryMutation(add, grocery);
  await addToSyncQueue(add, grocery);
}

const queued = () => [...f.storage].filter(([key]) => key.startsWith('@hafa_grocery_scope_v2:') && key.endsWith(':queue'))
  .flatMap(([, rows]) => (JSON.parse(rows) as { owner: string; mutation: { mutation_id: string } }[]).map((row) => ({ owner: row.owner, id: row.mutation.mutation_id })));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.loaded = false;
  f.user = null;
  f.secrets.clear();
  f.secretOptions.clear();
  f.storage.clear();
  f.loads = 0;
  f.instance = null;
  f.status = 'error';
  f.reachable = false;
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!f.reachable) throw TypeError('Network request failed');
    return Response.json({ object: 'environment' });
  }));
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps the loading screen for the wait, then says sign-in can’t be reached, with Try again', async () => {
  vi.useFakeTimers();
  await open();
  expect(texts()).toContain('AppLoadingSkeleton');
  await wait(signInWaitMs - 100);
  expect(texts()).toContain('AppLoadingSkeleton');
  expect(texts()).not.toContain('Can’t reach sign-in right now');
  await wait(100);
  expect(texts()).toContain('Can’t reach sign-in right now');
  expect(button('Try again')).toBeDefined();
  // Nobody signed in here: nothing from the phone is shown.
  expect(texts()).not.toContain('Saved on this phone');
});

it('really reloads Clerk on Try again: a new provider after the old one has let go', async () => {
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  expect(f.loads).toBe(1);
  await act(async () => button('Try again').props.onPress());
  expect(f.loads).toBe(2);
  // Back to loading while it tries, then the same screen again if it still can't.
  expect(texts()).toContain('AppLoadingSkeleton');
  await wait(signInWaitMs);
  expect(texts()).toContain('Can’t reach sign-in right now');
  // It answers this time: the app opens.
  await act(async () => button('Try again').props.onPress());
  expect(f.loads).toBe(3);
  f.loaded = true;
  f.user = 'first';
  await act(async () => view!.update(<RootLayout />));
  expect(texts()).toContain('App');
  expect(texts()).not.toContain('Can’t reach sign-in right now');
});

it('reloads by itself when the network comes back and sign-in answers, paced, and not before', async () => {
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  // Still unreachable: back to the app. Nothing reloads.
  await cameBack();
  expect(f.loads).toBe(1);
  f.reachable = true;
  await wait(30_000);
  await act(async () => { f.network({ isConnected: false }); f.network({ isConnected: true }); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(2);
  // Reopened at once, not after another wait.
  await wait(1);
  expect(texts()).toContain('Can’t reach sign-in right now');
  // Paced: coming back to the app right away doesn't reload again.
  await cameBack();
  expect(f.loads).toBe(2);
  await wait(60_000);
  await cameBack();
  expect(f.loads).toBe(3);
});

it('backs off between checks that sign-in doesn’t answer, and Try again still reloads at once', async () => {
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  await cameBack();
  expect(checks()).toBe(1);
  // Each failed check waits longer before the next: 30 seconds, then a minute.
  await cameBack();
  await act(async () => { f.network({ isConnected: false }); f.network({ isConnected: true }); await vi.advanceTimersByTimeAsync(1); });
  expect(checks()).toBe(1);
  await wait(30_000);
  await cameBack();
  expect(checks()).toBe(2);
  await wait(30_000);
  await cameBack();
  expect(checks()).toBe(2);
  await wait(30_000);
  await cameBack();
  expect(checks()).toBe(3);
  expect(f.loads).toBe(1);
  await act(async () => button('Try again').props.onPress());
  expect(f.loads).toBe(2);
});

it('doesn’t check or reload while Clerk is still loading', async () => {
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  f.reachable = true;
  f.status = 'loading';
  await act(async () => view!.update(<RootLayout />));
  await cameBack();
  expect(checks()).toBe(0);
  expect(f.loads).toBe(1);
  f.status = 'error';
  await act(async () => view!.update(<RootLayout />));
  await cameBack();
  expect(checks()).toBe(1);
  expect(f.loads).toBe(2);
});

it('doesn’t reload when Clerk loads while sign-in is being checked', async () => {
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  await cameBack();
  expect(checks()).toBe(1);
  f.loaded = true;
  f.user = 'first';
  await act(async () => view!.update(<RootLayout />));
  await act(async () => { answer(Response.json({ object: 'environment' })); await vi.advanceTimersByTimeAsync(1); });
  expect(f.loads).toBe(1);
  expect(texts()).toContain('App');
});

it('shows the saved account’s grocery list and kept recipes, read-only, under the plain screen', async () => {
  await signedInHereBefore();
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  expect(texts()).toContain('Saved on this phone');
  expect(texts()).toContain('Lemons');
  // A change made offline before, still queued: shown as made, and still waiting to be sent.
  expect(texts()).toContain('Onions');
  expect(texts()).toContain('Chicken kelaguen');
  expect(view!.root.findAll((node) => String(node.type) === 'TextInput')).toEqual([]);
  const row = view!.root.findAll((node) => String(node.type) === 'TouchableOpacity')[0];
  await act(async () => row.props.onPress());
  expect(texts()).toContain('Rinse the rice.');
});

it('shows nothing from the phone for another Clerk instance, another account, or after sign-out', async () => {
  await signedInHereBefore();
  // A sign-out forgets the account first.
  await forgetSignedIn();
  expect(await readOfflineShelf(await record.read())).toBeNull();
  // The record of another account than the one these copies belong to.
  await record.save('second', 'session-second');
  expect(await readOfflineShelf(await record.read())).toBeNull();
  // The record of this account, but from another Clerk instance's build.
  await createSignedInRecord({
    getItemAsync: async () => null, setItemAsync: async (key, value) => { f.secrets.set(key, value); }, deleteItemAsync: async () => {},
  }, 'pk_live_other').save('first', 'session-first');
  expect(await record.read()).toBeNull();
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  expect(texts()).toContain('Can’t reach sign-in right now');
  expect(texts()).not.toContain('Saved on this phone');
  expect(texts()).not.toContain('Lemons');
});

it('keeps queued grocery changes through the outage and hands them to the same account when sign-in is back', async () => {
  await signedInHereBefore();
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  await act(async () => button('Try again').props.onPress());
  f.loaded = true;
  f.user = 'first';
  await act(async () => view!.update(<RootLayout />));
  expect(texts()).toContain('App');
  vi.useRealTimers();
  // What AuthTokenSync does once Clerk has loaded: bind the same account again. Its queue is still on the phone,
  // under the same stable owner, for the grocery sync to send.
  await offlineRecipes.bindSubject('first');
  await bindOfflineGroceryIdentity('first');
  expect(JSON.parse(offlineRecipes.scope())[1]).toBe('app-first');
  expect(f.secretOptions.get('hafa.signed-in')).toEqual({ keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
  expect(queued()).toEqual([{ owner: 'app-first', id: 'queued-onions' }]);
  expect(await record.read()).toEqual({ instance, userId: 'first', sessionId: 'session-first' });
});

it('keeps the first account’s queued changes away from a different account that signs in instead', async () => {
  await signedInHereBefore();
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  f.loaded = true;
  f.user = 'second';
  await act(async () => view!.update(<RootLayout />));
  vi.useRealTimers();
  await offlineRecipes.bindSubject('second');
  await bindOfflineGroceryIdentity('second');
  await offlineRecipes.verify('second', 'app-second');
  expect(await getPendingSyncQueue(getGroceryStorageLease())).toEqual([]);
  // The first account's queue stays on the phone for when it signs in again; its copies are gone.
  expect(queued()).toEqual([{ owner: 'app-first', id: 'queued-onions' }]);
  expect(await readOfflineShelf({ instance, userId: 'first', sessionId: 'session-first' })).toBeNull();
  expect(await record.read()).toEqual({ instance, userId: 'second', sessionId: 'session-second' });
});

it('counts sign-in as answering only on an OK JSON answer from the key’s own host', async () => {
  const { signInReachable } = await import('@/lib/signInFallback');
  const transport = vi.fn(async () => Response.json({ object: 'environment' }));
  expect(await signInReachable(instance, transport as unknown as typeof fetch)).toBe(true);
  expect((transport.mock.calls[0] as unknown[])[0]).toBe('https://clerk.example.test/v1/environment?_is_native=1');
  expect(await signInReachable(instance, (async () => new Response('Bad gateway', { status: 502 })) as typeof fetch)).toBe(false);
  expect(await signInReachable(instance, (async () => new Response('<html>Sign in to Wi-Fi</html>', { status: 200 })) as typeof fetch)).toBe(false);
  expect(await signInReachable('pk_test_%%%', transport as unknown as typeof fetch)).toBe(false);
});

it('shows no “Saved on this phone” for an empty grocery list and no kept recipes', async () => {
  await record.save('first', 'session-first');
  await offlineRecipes.bindSubject('first');
  await offlineRecipes.verify('first', 'app-first');
  await bindOfflineGroceryIdentity('first');
  await cacheGrocerySnapshot(snapshot([]), getGroceryStorageLease());
  expect(await readOfflineShelf(await record.read())).toBeNull();
  vi.useFakeTimers();
  await open();
  await wait(signInWaitMs);
  expect(texts()).toContain('Can’t reach sign-in right now');
  expect(texts()).not.toContain('Saved on this phone');
});

it('shows a kept recipe’s component notes under each component and its recipe notes after them', async () => {
  const kept = { id: 'r2', is_owner: true, extracted: { title: 'Kelaguen with titiyas', notes: 'Keeps two days in the fridge.',
    components: [
      { name: 'Kelaguen', ingredients: [{ quantity: '1', unit: 'lb', name: 'chicken' }], steps: ['Grill the chicken.'], notes: 'Add lemon to taste.' },
      { name: 'Titiyas', ingredients: [{ quantity: '2', unit: 'cups', name: 'flour' }], steps: ['Roll thin.'] },
    ] } } as unknown as Recipe;
  await act(async () => { view = create(<SignInUnreachable shelf={{ groceries: null, recipes: [{ recipe: kept, savedAt: 0, pinned: false }] }} onRetry={() => {}} />); });
  await act(async () => view!.root.findAll((node) => String(node.type) === 'TouchableOpacity')[0].props.onPress());
  const lines = view!.root.findAll((node) => String(node.type) === 'Text' && typeof node.props.children === 'string')
    .map((node) => node.props.children as string);
  const at = (text: string) => lines.indexOf(text);
  expect(at('Add lemon to taste.')).toBeGreaterThan(-1);
  expect(at('Add lemon to taste.')).toBeLessThan(at('Titiyas'));
  expect(at('Keeps two days in the fridge.')).toBeGreaterThan(at('Titiyas'));
});

it('opens and closes each kept recipe by itself, so a tap never moves the card tapped', async () => {
  const recipes = [recipe('r1', 'Chicken kelaguen'), recipe('r2', 'Red rice')].map((kept) => ({ recipe: kept, savedAt: 0, pinned: false }));
  await act(async () => { view = create(<SignInUnreachable shelf={{ groceries: null, recipes }} onRetry={() => {}} />); });
  const cards = () => view!.root.findAll((node) => String(node.type) === 'TouchableOpacity');
  const steps = () => (texts().match(/Rinse the rice\./g) ?? []).length;
  await act(async () => cards()[0].props.onPress());
  await act(async () => cards()[1].props.onPress());
  // The first stays open when the second opens.
  expect(cards().map((card) => card.props.accessibilityState.expanded)).toEqual([true, true]);
  expect(steps()).toBe(2);
  await act(async () => cards()[1].props.onPress());
  expect(cards().map((card) => card.props.accessibilityState.expanded)).toEqual([true, false]);
  expect(steps()).toBe(1);
});
