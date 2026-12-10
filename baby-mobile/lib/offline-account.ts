import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/expo";
import { createVault, storageKey, type SecretStorage } from "./vault";

/**
 * When sign-in (Clerk) can't be reached, Håfa Baby can still open what's saved on this phone, for the account last signed
 * in here and only that one. Nothing goes to the API meanwhile: there's no token to send, so the outbox holds every change
 * until Clerk loads and gives one.
 */
export interface SavedAccount {
  /** `${clerkEnvironment}:${clerkKey}`: another Clerk instance's account is never opened. */
  instance: string;
  userId: string;
  sessionId: string;
}
/** How long the spinner stays before offline mode (or the plain "can't reach sign-in" screen) is offered. */
export const offlineWaitMs = 8000;
export const offlineBanner = "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.";
const recordKey = "hb.signed-in";

/** The account Clerk last said was signed in on this phone. Cleared whenever Clerk says nobody is. */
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
export type SignedInRecord = ReturnType<typeof createSignedInRecord>;

/**
 * Offline opens only for the saved account whose identity is still in its own vault (written the last time the API
 * answered as it), with no sign-out left half done. Its data stays under the same keys as when it's online.
 */
export async function openableOffline(storage: SecretStorage, saved: SavedAccount | null) {
  if (!saved) return false;
  const binding = `${saved.instance}:${saved.userId}`;
  try {
    if ((await storage.getItemAsync(storageKey(binding) + ".cleanup")) !== null) return false;
    const identity = await createVault(storage, "identity:" + binding, () => "unused").read<{ id?: string }>();
    return typeof identity?.id === "string" && !!identity.id;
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
  storage: SecretStorage,
  instance: string,
  wait = offlineWaitMs
): { state: SignInState; end: () => Promise<void> } {
  const record = useRef(createSignedInRecord(storage, instance)).current;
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
  const end = async () => {
    setSaved(null);
    await record.clear().catch(() => undefined);
  };
  if (auth.isLoaded) return { state: { kind: "clerk" }, end };
  if (!late || saved === undefined) return { state: { kind: "waiting" }, end };
  return { state: saved ? { kind: "offline", account: saved } : { kind: "unreachable" }, end };
}

/**
 * Whether Clerk's frontend API answers at all now (any HTTP status), from the publishable key's own host. Clerk only loads
 * once per provider, so the app reloads it (a new provider) only when this says it can.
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
    await transport(`https://${host}/v1/environment?_is_native=1`, { signal: abort.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface OfflineSession {
  account: SavedAccount;
  /** Closes offline mode (after an offline sign-out): the saved account is forgotten. */
  end: () => Promise<void>;
  /** Clerk is reloaded with a new provider, which reopens the account: what's being saved finishes first. */
  settles: (pending: () => Promise<unknown>) => () => void;
}
/** Set only while the app is open offline for the saved account. */
export const OfflineAccount = createContext<OfflineSession | null>(null);
export const useOfflineAccount = () => useContext(OfflineAccount);

/** Thrown in place of a token: the API client reads it as being offline (status 0), so queued work waits. */
const unreachableToken = async (): Promise<string | null> => {
  throw Error("Sign-in can’t be reached right now.");
};
/** Clerk's account, or the saved one while the app is open offline. */
export function useAccount() {
  const auth = useAuth(), offline = useOfflineAccount();
  if (offline && !auth.isLoaded)
    return { isLoaded: true, isSignedIn: true, userId: offline.account.userId, sessionId: offline.account.sessionId,
      getToken: unreachableToken as typeof auth.getToken, offline: true } as const;
  return { isLoaded: auth.isLoaded, isSignedIn: auth.isSignedIn, userId: auth.userId, sessionId: auth.sessionId,
    getToken: auth.getToken, offline: false } as const;
}
