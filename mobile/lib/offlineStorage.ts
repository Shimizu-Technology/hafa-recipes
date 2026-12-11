import { groceryAccountScope } from './groceryAccountScope';
import { COLLAPSED_SECTIONS_STORAGE_KEY, LEGACY_COLLAPSED_SECTIONS_KEY, clearCollapsedSections } from './groceryCollapse';
import { offlineRecipes } from './offlineRecipes';
/** Account-scoped grocery snapshots and durable mutation queue. */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';

import { applyOptimisticGroceryMutation } from './grocerySync';
import type { GroceryMutationRequest, GrocerySnapshot } from '../types/recipe';

const IDENTITY_KEY = '@hafa_grocery_identity_v2';
const ACTIVE_SCOPE_KEY = '@hafa_grocery_active_scope_v2';
const SCOPE_PREFIX = '@hafa_grocery_scope_v2:';
const LEGACY_KEYS = ['@hafa_grocery_list', '@hafa_grocery_count', '@hafa_pending_sync', '@hafa_last_sync'];
// Which recipe groups are folded is private to the account too. The legacy
// key is migrated by the Grocery tab, so it is cleared only with the account.
const DISPLAY_KEYS = [COLLAPSED_SECTIONS_STORAGE_KEY, LEGACY_COLLAPSED_SECTIONS_KEY];

interface GroceryStorageScope {
  owner?: string | null;
  accountScopeId: string;
  listId: string;
}

export interface PendingGroceryMutation {
  mutation: GroceryMutationRequest;
  queued_at: string;
  ownerGeneration?: string | null;
  owner?: string | null;
}

export interface GroceryStorageLease {
  readonly recipeScope?: string;
  readonly identityEpoch: number;
  readonly scopeEpoch: number;
  readonly identityHash: string;
}

let storageChain: Promise<unknown> = Promise.resolve();
let identityEpoch = 0;
let scopeEpoch = 0;
let identityReady = false;
let boundIdentityHash: string | null = null;

export function assertGroceryStorageLease(lease: GroceryStorageLease): void {
  if (
    lease.recipeScope !== undefined && lease.recipeScope !== offlineRecipes.scope() ||
    !identityReady ||
    lease.identityHash !== boundIdentityHash ||
    lease.identityEpoch !== identityEpoch ||
    lease.scopeEpoch !== scopeEpoch
  ) {
    throw new Error('Grocery storage identity or list scope changed.');
  }
}

export function getGroceryStorageLease(): GroceryStorageLease {
  if (!boundIdentityHash) throw new Error('Grocery storage identity is not bound.');
  const lease = { identityEpoch, scopeEpoch, identityHash: boundIdentityHash, recipeScope: offlineRecipes.scope() };
  assertGroceryStorageLease(lease);
  return lease;
}

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = storageChain.then(operation, operation);
  storageChain = result.then(() => undefined, () => undefined);
  return result;
}

function scopeId(scope: GroceryStorageScope): string {
  return `${scope.owner ? encodeURIComponent(scope.owner) + ':' : ''}${encodeURIComponent(scope.accountScopeId)}:${encodeURIComponent(scope.listId)}`;
}

function snapshotKey(scope: GroceryStorageScope): string {
  return `${SCOPE_PREFIX}${scopeId(scope)}:snapshot`;
}

function queueKey(scope: GroceryStorageScope): string {
  return `${SCOPE_PREFIX}${scopeId(scope)}:queue`;
}

function lastSyncKey(scope: GroceryStorageScope): string {
  return `${SCOPE_PREFIX}${scopeId(scope)}:last_sync`;
}

function scopeFromSnapshot(snapshot: GrocerySnapshot): GroceryStorageScope {
  return { owner: JSON.parse(offlineRecipes.scope())[1], accountScopeId: snapshot.account_scope_id, listId: snapshot.list.id };
}

function sameScope(left: GroceryStorageScope, right: GroceryStorageScope): boolean {
  return (left.owner ?? null) === (right.owner ?? null) && left.accountScopeId === right.accountScopeId && left.listId === right.listId;
}

async function getActiveScopeUnsafe(): Promise<GroceryStorageScope | null> {
  const raw = await AsyncStorage.getItem(ACTIVE_SCOPE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GroceryStorageScope>;
    if (typeof parsed.accountScopeId !== 'string' || typeof parsed.listId !== 'string') return null;
    if ((parsed.owner ?? null) !== JSON.parse(offlineRecipes.scope())[1]) return null;
    return { owner: parsed.owner, accountScopeId: parsed.accountScopeId, listId: parsed.listId };
  } catch {
    return null;
  }
}

async function setActiveScopeUnsafe(scope: GroceryStorageScope): Promise<void> {
  const previous = await getActiveScopeUnsafe();
  if (previous && !sameScope(previous, scope)) {
    await AsyncStorage.multiRemove([snapshotKey(previous), lastSyncKey(previous)]);
  }
  await AsyncStorage.setItem(ACTIVE_SCOPE_KEY, JSON.stringify(scope));
}

async function privateGroceryKeys(): Promise<string[]> {
  const keys = await AsyncStorage.getAllKeys();
  return keys.filter((key) => key === ACTIVE_SCOPE_KEY || key === IDENTITY_KEY || key.startsWith(SCOPE_PREFIX) || LEGACY_KEYS.includes(key) || DISPLAY_KEYS.includes(key));
}

async function clearPrivateGroceryStorage(deletedOwner?: string): Promise<void> {
  await clearCollapsedSections();
  const keys = await privateGroceryKeys();
  const remove = keys.filter(key => !key.startsWith(SCOPE_PREFIX) || !key.endsWith(':queue'));
  if (deletedOwner) {
    const accountScope = await groceryAccountScope(deletedOwner);
    for (const key of keys.filter(key => key.startsWith(SCOPE_PREFIX) && key.endsWith(':queue'))) {
      const rows = parseQueue(await AsyncStorage.getItem(key));
      const ownedKey = key.startsWith(`${SCOPE_PREFIX}${encodeURIComponent(deletedOwner)}:`) || key.startsWith(`${SCOPE_PREFIX}${accountScope}:`);
      const kept = ownedKey ? [] : rows.filter(entry => (queueOwner(entry)) !== deletedOwner);
      if (!kept.length) remove.push(key);
      else if (kept.length !== rows.length) await AsyncStorage.setItem(key, JSON.stringify(kept));
    }
  }
  if (remove.length > 0) await AsyncStorage.multiRemove(remove);
}

/** Clerk is only a local privacy boundary; the API's stable scope owns data. */
export function bindOfflineGroceryIdentity(clerkUserId: string | null): Promise<void> {
  const requestedIdentityEpoch = ++identityEpoch;
  ++scopeEpoch;
  identityReady = false;
  return serialized(async () => {
    if (requestedIdentityEpoch !== identityEpoch) return;
    if (!clerkUserId) {
      await clearPrivateGroceryStorage();
      boundIdentityHash = null;
      identityReady = true;
      return;
    }
    const identityHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, clerkUserId);
    if (requestedIdentityEpoch !== identityEpoch) return;
    const previousHash = await AsyncStorage.getItem(IDENTITY_KEY);
    if (previousHash !== identityHash) await clearPrivateGroceryStorage();
    await AsyncStorage.setItem(IDENTITY_KEY, identityHash);
    await AsyncStorage.multiRemove(LEGACY_KEYS);
    if (requestedIdentityEpoch === identityEpoch) {
      boundIdentityHash = identityHash;
      identityReady = true;
    }
  });
}

export function cacheGrocerySnapshot(
  snapshot: GrocerySnapshot,
  lease: GroceryStorageLease,
): Promise<void> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = scopeFromSnapshot(snapshot);
    await setActiveScopeUnsafe(scope);
    await AsyncStorage.multiSet([
      [snapshotKey(scope), JSON.stringify(snapshot)],
      [lastSyncKey(scope), new Date().toISOString()],
    ]);
  });
}

/** Atomically overlay the current durable queue onto a fresh server snapshot. */
export function cacheServerGrocerySnapshot(
  serverSnapshot: GrocerySnapshot,
  lease: GroceryStorageLease,
): Promise<GrocerySnapshot> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const serverScope = scopeFromSnapshot(serverSnapshot);
    // #357 stamped queue entries with stable owner + generation, but used the
    // old list-only key. Migrate only records whose owner is already proven.
    const legacyKey = queueKey({ accountScopeId: serverScope.accountScopeId, listId: serverScope.listId });
    const legacyRaw = await AsyncStorage.getItem(legacyKey); assertGroceryStorageLease(lease);
    if (serverScope.owner && legacyRaw) {
      const legacy = parseQueue(legacyRaw);
      // Even pre-3.0 ownerless records have a proven owner here: the API's
      // account_scope_id is a stable per-user namespace, including shared lists.
      const owned = legacy.filter(entry => queueEntryBelongsToOwner(entry) || (!entry.owner && !entry.ownerGeneration));
      if (owned.length) {
        const target = queueKey(serverScope), current = parseQueue(await AsyncStorage.getItem(target));
        assertGroceryStorageLease(lease);
        await AsyncStorage.setItem(target, JSON.stringify([...current, ...owned.filter(entry => !current.some(value => value.mutation.mutation_id === entry.mutation.mutation_id)).map(entry => ({ ...entry, owner: serverScope.owner }))]));
        assertGroceryStorageLease(lease);
        await AsyncStorage.setItem(legacyKey, JSON.stringify(legacy.filter(entry => !owned.includes(entry))));
      }
    }
    const activeScope = serverScope;
    let snapshot = serverSnapshot;
    if (activeScope && sameScope(activeScope, serverScope)) {
      const raw = await AsyncStorage.getItem(queueKey(activeScope));
      if (raw) {
        try {
          const queue = JSON.parse(raw) as PendingGroceryMutation[];
          snapshot = queue
            .filter((entry) => entry.mutation?.list_id === serverScope.listId && queueEntryBelongsToOwner(entry))
            .reduce(
              (current, entry) =>
                applyOptimisticGroceryMutation(current, entry.mutation),
              serverSnapshot,
            );
        } catch {
          // A corrupt queue is ignored; the authoritative server state wins.
        }
      }
    }
    await setActiveScopeUnsafe(serverScope);
    await AsyncStorage.multiSet([
      [snapshotKey(serverScope), JSON.stringify(snapshot)],
      [lastSyncKey(serverScope), new Date().toISOString()],
    ]);
    return snapshot;
  });
}

export function getCachedGrocerySnapshot(
  lease: GroceryStorageLease,
): Promise<GrocerySnapshot | null> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (!scope) return null;
    const raw = await AsyncStorage.getItem(snapshotKey(scope));
    if (!raw) return null;
    try {
      const snapshot = JSON.parse(raw) as GrocerySnapshot;
      if (snapshot.account_scope_id !== scope.accountScopeId || snapshot.list?.id !== scope.listId || !Array.isArray(snapshot.items)) return null;
      return snapshot;
    } catch {
      return null;
    }
  });
}

/**
 * Read-only, while sign-in can't be reached and nothing is bound: the list last cached for this Clerk user and stable
 * owner, queued changes included (they're applied to it as they're made). Null for anyone else.
 */
export function peekCachedGrocerySnapshot(clerkUserId: string, owner: string): Promise<GrocerySnapshot | null> {
  return serialized(async () => {
    const identityHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, clerkUserId);
    if ((await AsyncStorage.getItem(IDENTITY_KEY)) !== identityHash) return null;
    try {
      const scope = JSON.parse((await AsyncStorage.getItem(ACTIVE_SCOPE_KEY)) ?? 'null') as GroceryStorageScope | null;
      if (!scope || scope.owner !== owner) return null;
      const snapshot = JSON.parse((await AsyncStorage.getItem(snapshotKey(scope))) ?? 'null') as GrocerySnapshot | null;
      return snapshot && snapshot.account_scope_id === scope.accountScopeId && snapshot.list?.id === scope.listId && Array.isArray(snapshot.items)
        ? snapshot : null;
    } catch {
      return null;
    }
  });
}

export function getLastSyncTime(lease: GroceryStorageLease): Promise<string | null> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    return scope ? AsyncStorage.getItem(lastSyncKey(scope)) : null;
  });
}

export function applyLocalGroceryMutation(
  mutation: GroceryMutationRequest,
  lease: GroceryStorageLease,
): Promise<GrocerySnapshot> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (!scope || scope.listId !== mutation.list_id) throw new Error('No matching grocery snapshot is available offline.');
    const raw = await AsyncStorage.getItem(snapshotKey(scope));
    if (!raw) throw new Error('No grocery snapshot is available offline.');
    const snapshot = JSON.parse(raw) as GrocerySnapshot;
    const updated = applyOptimisticGroceryMutation(snapshot, mutation);
    await AsyncStorage.setItem(snapshotKey(scope), JSON.stringify(updated));
    return updated;
  });
}

export function addToSyncQueue(
  mutation: GroceryMutationRequest,
  lease: GroceryStorageLease,
): Promise<void> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (!scope || scope.listId !== mutation.list_id) throw new Error('Cannot queue a grocery mutation for an inactive list.');
    const key = queueKey(scope);
    const raw = await AsyncStorage.getItem(key);
    const queue = raw ? (JSON.parse(raw) as PendingGroceryMutation[]) : [];
    if (!queue.some((entry) => entry.mutation.mutation_id === mutation.mutation_id)) {
      assertGroceryStorageLease(lease);
      const ownerGeneration = offlineRecipes.ownerGeneration();
      queue.push({ owner: JSON.parse(offlineRecipes.scope())[1], mutation, queued_at: new Date().toISOString(), ...(ownerGeneration ? { ownerGeneration } : {}) });
      await AsyncStorage.setItem(key, JSON.stringify(queue));
    }
  });
}

export function getPendingSyncQueue(
  lease: GroceryStorageLease,
): Promise<PendingGroceryMutation[]> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (!scope) return [];
    const raw = await AsyncStorage.getItem(queueKey(scope));
    if (!raw) return [];
    try {
      const queue = JSON.parse(raw) as PendingGroceryMutation[];
      assertGroceryStorageLease(lease);
      return queue.filter((entry) => entry.mutation?.list_id === scope.listId && queueEntryBelongsToOwner(entry));
    } catch {
      return [];
    }
  });
}

export function removeFromSyncQueue(
  mutationId: string,
  lease: GroceryStorageLease,
): Promise<void> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (!scope) return;
    const key = queueKey(scope);
    const raw = await AsyncStorage.getItem(key);
    const queue = raw ? (JSON.parse(raw) as PendingGroceryMutation[]) : [];
    await AsyncStorage.setItem(key, JSON.stringify(queue.filter((entry) => entry.mutation.mutation_id !== mutationId)));
  });
}

export function clearSyncQueue(lease: GroceryStorageLease): Promise<void> {
  return serialized(async () => {
    assertGroceryStorageLease(lease);
    const scope = await getActiveScopeUnsafe();
    if (scope) await AsyncStorage.removeItem(queueKey(scope));
  });
}

export async function hasPendingSync(lease: GroceryStorageLease): Promise<boolean> {
  return (await getPendingSyncQueue(lease)).length > 0;
}

export function clearActiveGroceryScope(lease: GroceryStorageLease): Promise<void> {
  return serialized(async () => {
    // A membership request may already have reached the server when Clerk starts
    // rebinding the same account. Wait for that bind, then clean only if this is
    // still the originating identity. A different account must remain untouched.
    if (lease.recipeScope !== undefined && lease.recipeScope !== offlineRecipes.scope()) return;
    const currentIdentityHash = await AsyncStorage.getItem(IDENTITY_KEY);
    if (lease.recipeScope !== undefined && lease.recipeScope !== offlineRecipes.scope()) return;
    if (currentIdentityHash !== lease.identityHash) return;
    ++scopeEpoch;
    const scope = await getActiveScopeUnsafe();
    if (scope) await AsyncStorage.multiRemove([snapshotKey(scope), queueKey(scope), lastSyncKey(scope), ACTIVE_SCOPE_KEY]);
    else await AsyncStorage.removeItem(ACTIVE_SCOPE_KEY);
  });
}

export function clearAllOfflineGroceryData(deletedOwner?: string): Promise<void> {
  ++identityEpoch;
  ++scopeEpoch;
  identityReady = false;
  boundIdentityHash = null;
  const recipesCleared = offlineRecipes.clear();
  return Promise.all([serialized(() => clearPrivateGroceryStorage(deletedOwner)), recipesCleared]).then(() => undefined);
}

// Stable-owner retirement also invalidates Clerk-scoped grocery work. A bootstrap
// with no prior authority leaves durable edits for the restored generation intact.
offlineRecipes.onRetire(previous => {
  if (!previous) return;
  scopeEpoch++;
  // Keep durable owner/list queues, but never admit the prior active snapshot.
  void serialized(async () => {
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(SCOPE_PREFIX) && (key.endsWith(':snapshot') || key.endsWith(':last_sync')));
    await AsyncStorage.multiRemove([...keys, ACTIVE_SCOPE_KEY]);
  }).catch(() => undefined);
});

function queueEntryBelongsToOwner(entry: PendingGroceryMutation): boolean {
  const owner = JSON.parse(offlineRecipes.scope())[1];
  const priorOwner = queueOwner(entry);
  return priorOwner === owner;
}

function parseQueue(raw: string | null): PendingGroceryMutation[] {
  try { const rows = JSON.parse(raw || '[]'); return Array.isArray(rows) ? rows.filter(entry => entry?.mutation?.mutation_id) : []; }
  catch { return []; }
}

function queueOwner(entry: PendingGroceryMutation): string | null | undefined {
  if (entry.owner) return entry.owner;
  if (!entry.ownerGeneration) return null;
  try { const parsed = JSON.parse(entry.ownerGeneration); return typeof parsed[0] === 'string' ? parsed[0] : undefined; }
  catch { return undefined; }
}
