import * as SecureStore from 'expo-secure-store';

export type AccountOnboardingState =
  | { status: 'idle' }
  | { status: 'pending'; sessionId: string; userId: string }
  | { status: 'failed'; sessionId: string; userId: string; error: unknown };

let onboardingState: AccountOnboardingState = { status: 'idle' };
const listeners = new Set<() => void>();
const ONBOARDING_INTENT_KEY = 'hafa.account-onboarding.intent.v1';
const VERIFIED_OWNER_KEY = 'hafa.account-access.verified-owner.v1';
const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

function setOnboardingState(next: AccountOnboardingState): void {
  onboardingState = next;
  listeners.forEach((listener) => listener());
}

export function subscribeToAccountOnboarding(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAccountOnboardingState(): AccountOnboardingState {
  return onboardingState;
}

export async function beginAccountOnboarding(sessionId: string, userId: string): Promise<void> {
  if (!sessionId || !userId) throw new Error('A completed account identity is required');
  await SecureStore.setItemAsync(
    ONBOARDING_INTENT_KEY,
    JSON.stringify({ sessionId, userId }),
    SECURE_STORE_OPTIONS,
  );
  setOnboardingState({ status: 'pending', sessionId, userId });
}

export async function restoreAccountOnboarding(sessionId: string, userId: string): Promise<void> {
  if (onboardingState.status !== 'idle') return;
  const stored = await SecureStore.getItemAsync(ONBOARDING_INTENT_KEY, SECURE_STORE_OPTIONS);
  if (!stored) return;
  // A new explicit sign-up can establish its in-memory intent while the read is in flight.
  if ((getAccountOnboardingState() as AccountOnboardingState).status !== 'idle') return;

  let intent: unknown;
  try {
    intent = JSON.parse(stored);
  } catch {
    throw new Error('The saved account setup request could not be verified');
  }

  if (
    !intent || typeof intent !== 'object' ||
    !('sessionId' in intent) || !('userId' in intent) ||
    typeof intent.sessionId !== 'string' || typeof intent.userId !== 'string'
  ) {
    throw new Error('The saved account setup request could not be verified');
  }

  if (intent.sessionId === sessionId && intent.userId === userId) {
    setOnboardingState({
      status: 'failed',
      sessionId,
      userId,
      error: new Error('Account setup was interrupted. Please try again.'),
    });
  } else {
    // An explicit account switch must never inherit another session's signup intent.
    await SecureStore.deleteItemAsync(ONBOARDING_INTENT_KEY, SECURE_STORE_OPTIONS);
  }
}

export function failAccountOnboarding(sessionId: string, error: unknown): void {
  if (onboardingState.status === 'pending' && onboardingState.sessionId === sessionId) {
    setOnboardingState({ status: 'failed', sessionId, userId: onboardingState.userId, error });
  }
}

export async function clearAccountOnboarding(sessionId?: string): Promise<void> {
  if (
    sessionId &&
    onboardingState.status !== 'idle' &&
    onboardingState.sessionId !== sessionId
  ) {
    return;
  }
  await SecureStore.deleteItemAsync(ONBOARDING_INTENT_KEY, SECURE_STORE_OPTIONS);
  setOnboardingState({ status: 'idle' });
}

// The exact owner (`sessionId:userId`) this phone verified for offline access. The gate reads it synchronously, so
// a revoke is seen by the very next render. Writes run one at a time, and a revoke bumps the epoch first: a remember
// that started before a revoke never writes after it.
let verifiedOwner: string | null = null;
let verifiedEpoch = 0;
let verifiedWrites: Promise<unknown> = Promise.resolve();
const verifiedListeners = new Set<() => void>();
// Sessions signed out or deleted on this phone. Clerk never reuses a session id, so none is verified again, whatever
// account check finishes late while sign-out or deletion is still under way.
const endedSessions = new Set<string>();
const ownerKey = (sessionId: string, userId: string) => `${sessionId}:${userId}`;

function setVerifiedOwner(next: string | null): void {
  if (verifiedOwner === next) return;
  verifiedOwner = next;
  verifiedListeners.forEach((listener) => listener());
}

function inOrder<T>(job: () => Promise<T>): Promise<T> {
  const result = verifiedWrites.then(job);
  verifiedWrites = result.catch(() => undefined);
  return result;
}

export function subscribeToVerifiedAccountOwner(listener: () => void): () => void {
  verifiedListeners.add(listener);
  return () => verifiedListeners.delete(listener);
}

/** `sessionId:userId` while that exact owner is verified for offline access on this phone, otherwise null. */
export function getVerifiedAccountOwner(): string | null {
  return verifiedOwner;
}

/** Offline access is safe only after this exact session and owner passed the API boundary. */
export async function rememberVerifiedAccountOwner(sessionId: string, userId: string): Promise<void> {
  if (!sessionId || !userId) throw new Error('A verified account identity is required');
  if (endedSessions.has(sessionId)) return;
  const epoch = verifiedEpoch;
  await inOrder(async () => {
    if (epoch !== verifiedEpoch || endedSessions.has(sessionId)) return;
    await SecureStore.setItemAsync(
      VERIFIED_OWNER_KEY,
      JSON.stringify({ sessionId, userId }),
      SECURE_STORE_OPTIONS,
    );
    if (epoch === verifiedEpoch) setVerifiedOwner(ownerKey(sessionId, userId));
  });
}

/** Loads this phone's verified owner; true only for this exact session and owner. */
export async function hasVerifiedAccountOwner(sessionId: string, userId: string): Promise<boolean> {
  if (!sessionId || !userId || endedSessions.has(sessionId)) return false;
  const epoch = verifiedEpoch;
  return inOrder(async () => {
    const stored = await SecureStore.getItemAsync(VERIFIED_OWNER_KEY, SECURE_STORE_OPTIONS);
    let exactOwner = false;
    if (stored) {
      try {
        const owner: unknown = JSON.parse(stored);
        exactOwner = Boolean(
          owner && typeof owner === 'object' &&
          'sessionId' in owner && owner.sessionId === sessionId &&
          'userId' in owner && owner.userId === userId,
        );
      } catch {
        exactOwner = false;
      }
      if (!exactOwner) await SecureStore.deleteItemAsync(VERIFIED_OWNER_KEY, SECURE_STORE_OPTIONS).catch(() => undefined);
    }
    if (epoch !== verifiedEpoch || endedSessions.has(sessionId)) return false;
    setVerifiedOwner(exactOwner ? ownerKey(sessionId, userId) : null);
    return exactOwner;
  });
}

/**
 * Revokes offline access before returning: the in-memory owner is gone synchronously, before any sign-out step or
 * cache clear can re-check the account. The keychain entry is deleted after any write already under way.
 */
export function clearVerifiedAccountOwner(): Promise<void> {
  verifiedEpoch += 1;
  setVerifiedOwner(null);
  return inOrder(() => SecureStore.deleteItemAsync(VERIFIED_OWNER_KEY, SECURE_STORE_OPTIONS));
}

/**
 * Sign-out and account deletion: revokes offline access as above, and for this session for good, so a check that
 * succeeds before the session is gone can't verify it again (#1094 review).
 */
export function endVerifiedAccountSession(sessionId: string): Promise<void> {
  endedSessions.add(sessionId);
  return clearVerifiedAccountOwner();
}
