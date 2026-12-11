import { useEffect, useRef, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

import { offlineRecipes, type OfflineRecipe } from './offlineRecipes';
import { peekCachedGrocerySnapshot } from './offlineStorage';
import type { GrocerySnapshot } from '@/types/recipe';

/**
 * When sign-in (Clerk) can't be reached, Håfa Recipes can't open: every screen asks the API, and there's no token to
 * send. After a short wait it says so, with Try again, and shows what this phone kept for the account last signed in
 * here, read-only. Nothing is written and nothing is sent until Clerk loads.
 */
export interface SavedAccount {
  /** The publishable key: another Clerk instance's account is never shown. */
  instance: string;
  userId: string;
  sessionId: string;
}
/** How long the loading screen stays before "Can't reach sign-in" is shown. */
export const signInWaitMs = 8000;
const recordKey = 'hafa.signed-in';
const recordOptions: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
type SecretStorage = Pick<typeof SecureStore, 'getItemAsync' | 'setItemAsync' | 'deleteItemAsync'>;

/** The account Clerk last said was signed in on this phone. Cleared whenever Clerk says nobody is, and at sign-out. */
export function createSignedInRecord(storage: SecretStorage, instance: string) {
  return {
    async read(): Promise<SavedAccount | null> {
      try {
        const saved = JSON.parse((await storage.getItemAsync(recordKey)) ?? 'null') as SavedAccount | null;
        return saved && saved.instance === instance && typeof saved.userId === 'string' && saved.userId &&
          typeof saved.sessionId === 'string' && saved.sessionId ? saved : null;
      } catch {
        return null;
      }
    },
    save: (userId: string, sessionId: string) =>
      storage.setItemAsync(recordKey, JSON.stringify({ instance, userId, sessionId } satisfies SavedAccount), recordOptions),
    clear: () => storage.deleteItemAsync(recordKey),
  };
}
/** First at every sign-out, so one left half done never shows this account's copies while sign-in is down. */
export const forgetSignedIn = () => SecureStore.deleteItemAsync(recordKey);

/** What this phone kept for the saved account: its grocery list and its offline recipe copies. */
export interface OfflineShelf {
  groceries: GrocerySnapshot | null;
  recipes: OfflineRecipe[];
}
/**
 * Only for the saved account, and only what's still bound to it: a sign-out clears the record first and these after,
 * so one left half done shows nothing. Another account's copies on this phone are never read.
 */
export async function readOfflineShelf(saved: SavedAccount | null): Promise<OfflineShelf | null> {
  if (!saved) return null;
  try {
    const kept = await offlineRecipes.peek(saved.userId);
    if (!kept) return null;
    const groceries = await peekCachedGrocerySnapshot(saved.userId, kept.owner).catch(() => null);
    return groceries?.items.length || kept.recipes.length ? { groceries, recipes: kept.recipes } : null;
  } catch {
    return null;
  }
}

export type SignInState = { kind: 'waiting' } | { kind: 'clerk' } | { kind: 'unreachable'; shelf: OfflineShelf | null };

/**
 * Clerk loaded: its answer, saved (or cleared) for next time. Still loading after `wait`: the "can't reach sign-in"
 * screen, with what's kept for the saved account (read before the screen shows, so nothing on it appears late). Once
 * Clerk loads it decides, as for any other sign-in.
 */
export function useSignInState(
  auth: { isLoaded: boolean; isSignedIn?: boolean; userId?: string | null; sessionId?: string | null },
  storage: SecretStorage,
  instance: string,
  wait = signInWaitMs,
): SignInState {
  const record = useRef(createSignedInRecord(storage, instance)).current;
  const [shelf, setShelf] = useState<OfflineShelf | null | undefined>(undefined),
    [late, setLate] = useState(false);
  // Read only once the wait is over: up to 20 MB of copies isn't parsed on every launch.
  useEffect(() => {
    if (!late || auth.isLoaded) return;
    let active = true;
    void record.read().then(readOfflineShelf).then((kept) => { if (active) setShelf(kept); });
    return () => { active = false; };
  }, [late, auth.isLoaded]);
  useEffect(() => {
    if (auth.isLoaded) return;
    const timer = setTimeout(() => setLate(true), wait);
    return () => clearTimeout(timer);
  }, [auth.isLoaded, wait]);
  useEffect(() => {
    if (!auth.isLoaded) return;
    if (auth.isSignedIn && auth.userId && auth.sessionId) void record.save(auth.userId, auth.sessionId).catch(() => undefined);
    else if (!auth.isSignedIn) void record.clear().catch(() => undefined);
  }, [auth.isLoaded, auth.isSignedIn, auth.userId, auth.sessionId]);
  if (auth.isLoaded) return { kind: 'clerk' };
  if (!late || shelf === undefined) return { kind: 'waiting' };
  return { kind: 'unreachable', shelf };
}

/**
 * Whether Clerk's frontend API is answering properly now: an OK JSON answer from the publishable key's own host, not an
 * error page or a captive portal's. Clerk only loads once per provider, so the app reloads it (a new provider) by
 * itself only when this says it can.
 */
export async function signInReachable(publishableKey: string, transport: typeof fetch = fetch, timeoutMs = 5000) {
  let host = '';
  try {
    host = atob(publishableKey.split('_')[2] ?? '').replace(/\$$/, '');
  } catch {
    return false;
  }
  if (!/^[a-z0-9.-]+$/i.test(host)) return false;
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const answer = await transport(`https://${host}/v1/environment?_is_native=1`, { signal: abort.signal });
    if (!answer.ok) return false;
    const body: unknown = await answer.json();
    return !!body && typeof body === 'object';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How often sign-in may be checked by itself (coming back to the app, the network coming back), across reloads: after
 * each check, answered or not, the next waits twice as long, up to 10 minutes. Try again always reloads. A load that
 * succeeds starts it afresh.
 */
export function createReconnectPace(now = Date.now, first = 30_000, longest = 10 * 60_000) {
  let next = 0, pause = first;
  return {
    allows: () => now() >= next,
    tried() {
      next = now() + pause;
      pause = Math.min(pause * 2, longest);
    },
    loaded() {
      next = 0;
      pause = first;
    },
  };
}
export type ReconnectPace = ReturnType<typeof createReconnectPace>;
