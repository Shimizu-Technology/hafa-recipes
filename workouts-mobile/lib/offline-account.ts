import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Storage } from "./drafts";
import { createVerifiedIdentityCache } from "./enrollment-bootstrap";
import { logoutRecoveryKey } from "./logout-recovery";

/**
 * When sign-in (Clerk) can't be reached, Håfa Workouts can still open what's saved on this phone (the workout in
 * progress, results waiting to send), for the account last signed in here and only that one. Nothing goes to the API
 * meanwhile: there's no token to send, so results wait in the queue until Clerk loads and gives one.
 */
export interface SavedAccount {
  /** `${clerkEnvironment}:${clerkKey}`: another Clerk instance's account is never opened. */
  instance: string;
  userId: string;
  sessionId: string;
}
type SecretStorage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};
/** While open offline and active, how often a paced check of sign-in is offered. */
export const reconnectEveryMs = 30_000;
/** How long the spinner stays before offline mode (or the plain "can't reach sign-in" screen) is offered. */
export const offlineWaitMs = 8000;
export const offlineBanner = "Can’t reach sign-in right now. Workouts you log are saved on this phone and will sync when it’s back. Tap to check again.";
const recordKey = "hafa-workouts.signed-in";

/** The account Clerk last said was signed in on this phone. Cleared whenever Clerk says nobody is, and first at sign-out. */
export function createSignedInRecord(storage: SecretStorage, instance: string) {
  return {
    async read(): Promise<SavedAccount | null> {
      try {
        const saved = JSON.parse((await storage.getItemAsync(recordKey)) ?? "null") as SavedAccount | null;
        return saved && saved.instance === instance && typeof saved.userId === "string" && saved.userId &&
          typeof saved.sessionId === "string" && saved.sessionId ? saved : null;
      } catch {
        return null;
      }
    },
    save: (userId: string, sessionId: string) =>
      storage.setItemAsync(recordKey, JSON.stringify({ instance, userId, sessionId } satisfies SavedAccount)),
    clear: () => storage.deleteItemAsync(recordKey),
  };
}

/**
 * Offline opens only for the saved account whose identity this phone verified with the API (the mapping a device erase
 * removes), with no deleted-account sign-out waiting to finish. A sign-out clears the saved account before it starts,
 * so one left half done never opens. Its data stays under the same keys as when it's online.
 */
export async function openableOffline(storage: Storage, saved: SavedAccount | null) {
  if (!saved) return false;
  const binding = `${saved.instance}:${saved.userId}`;
  try {
    if ((await storage.getItem(logoutRecoveryKey(binding))) !== null) return false;
    const identity = await createVerifiedIdentityCache(storage).load(binding);
    if (!identity) return false;
    return (await storage.getItem(`hafa-workouts:device-cleanup:v1:${encodeURIComponent(identity.id)}`)) === null;
  } catch {
    return false;
  }
}

export type SignInState =
  | { kind: "waiting" }
  | { kind: "clerk" }
  | { kind: "offline"; account: SavedAccount }
  | { kind: "unreachable" };

/**
 * Clerk loaded: its answer, saved (or cleared) for next time. Still loading after `wait`: offline for the account saved
 * here, or the plain screen. Once Clerk loads it decides again, as for any other sign-in or account change.
 */
export function useSignInState(
  auth: { isLoaded: boolean; isSignedIn?: boolean; userId?: string | null; sessionId?: string | null },
  secrets: SecretStorage,
  storage: Storage,
  instance: string,
  wait = offlineWaitMs
): SignInState {
  const record = useRef(createSignedInRecord(secrets, instance)).current;
  const [saved, setSaved] = useState<SavedAccount | null | undefined>(undefined),
    [late, setLate] = useState(false);
  useEffect(() => {
    let active = true;
    void record.read().then(async (account) => {
      const openable = await openableOffline(storage, account);
      if (active) setSaved(openable ? account : null);
    });
    return () => { active = false; };
  }, []);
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
  if (auth.isLoaded) return { kind: "clerk" };
  if (!late || saved === undefined) return { kind: "waiting" };
  return saved ? { kind: "offline", account: saved } : { kind: "unreachable" };
}

/**
 * Whether Clerk's frontend API is answering properly now: an OK JSON answer from the publishable key's own host, not an
 * error page or a captive portal's. Clerk only loads once per provider, so the app reloads it (a new provider) only when
 * this says it can.
 */
export async function signInReachable(publishableKey: string, transport: typeof fetch = fetch, timeoutMs = 5000) {
  let host = "";
  try {
    host = atob(publishableKey.split("_")[2] ?? "").replace(/\$$/, "");
  } catch {
    return false;
  }
  if (!/^[a-z0-9.-]+$/i.test(host)) return false;
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const answer = await transport(`https://${host}/v1/environment?_is_native=1`, { signal: abort.signal });
    if (!answer.ok) return false;
    const body: unknown = await answer.json();
    return !!body && typeof body === "object";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How often sign-in may be checked (and Clerk reloaded) by itself: coming back to the app or to a tab, or while open.
 * After each check or reload the next waits twice as long, up to 10 minutes, so a flaky network doesn't reopen the app
 * over and over. A tap on the banner always checks. A load that succeeds starts it afresh.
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

export interface OfflineSession {
  account: SavedAccount;
  /**
   * Clerk is reloaded with a new provider, which reopens the account: the training store's writes finish first, and
   * while `busy` says a workout is in progress it waits.
   */
  settles: (pending: () => Promise<unknown>, busy?: () => boolean) => () => void;
}
/** Set only while the app is open offline for the saved account. */
export const OfflineAccount = createContext<OfflineSession | null>(null);

/** Before Clerk is reloaded under the open account: every write under way finishes. False when any of them failed. */
export async function beforeReload(settles: Iterable<() => Promise<unknown>>) {
  const settled = await Promise.allSettled([...settles].map((settle) => settle()));
  return settled.every((result) => result.status === "fulfilled");
}
/** Whether offline mode's banner is on screen (fading out too): pages under it leave the top inset to it. */
export const BannerShown = createContext(false);
export const useOfflineAccount = () => useContext(OfflineAccount);
