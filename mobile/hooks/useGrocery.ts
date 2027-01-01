import { recipeScope, assertRecipeScope } from '@/lib/recipeQueryScope';
import { useRecipeQueryClient as useQueryClient, useRecipeMutation as useMutation } from '@/hooks/useRecipeQuery';
import { combineGroceryLines } from '@/lib/combineIngredients';
import { ingredientToGroceryItem } from '@/lib/recipeTrust';
import { noteOwnGroceryChange, ownGroceryChanges, PLAN_TO_GROCERY_KEY, takeBackOwnGroceryChange } from '@/lib/steadyGroceries';
/** Durable, account-scoped grocery synchronization hooks. */

import { useIsMutating, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { pantryKeys } from './usePantry';
import {
  addToSyncQueue,
  assertGroceryStorageLease,
  cacheGrocerySnapshot,
  cacheServerGrocerySnapshot,
  clearActiveGroceryScope,
  getGroceryStorageLease,
  getCachedGrocerySnapshot,
  getPendingSyncQueue,
  hasPendingSync,
  removeFromSyncQueue,
  type GroceryStorageLease,
} from '@/lib/offlineStorage';
import {
  applyOptimisticGroceryMutation,
  createAddMutation,
  createCheckedMutation,
  createDeleteMutation,
  createUpdateMutation,
  isRetryableGroceryError,
  sendGroceryMutationWithRetry,
} from '@/lib/grocerySync';
import {
  publishConfirmedGrocerySnapshot,
  requestGroceryWidgetRefresh,
} from '@/lib/groceryWidget';
import type {
  GroceryItem,
  GroceryItemChanges,
  GroceryItemCreate,
  GroceryMutationRequest,
  GrocerySnapshot,
  Ingredient,
} from '@/types/recipe';
import { useNetworkStatus, useOnlineCallback } from './useNetworkStatus';

export const groceryKeys = {
  all: ['grocery'] as const,
  snapshot: () => [...groceryKeys.all, 'snapshot'] as const,
  pending: () => [...groceryKeys.all, 'pendingSync'] as const,
};

let groceryMutationChain: Promise<unknown> = Promise.resolve();

function serializeGroceryMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = groceryMutationChain.then(operation, operation);
  groceryMutationChain = result.then(() => undefined, () => undefined);
  return result;
}

async function fetchAndCacheSnapshot(
  lease = getGroceryStorageLease(),
): Promise<GrocerySnapshot> {
  const serverSnapshot = confirmedSnapshot(await api.getGrocerySnapshot());
  assertGroceryStorageLease(lease);
  void publishConfirmedGrocerySnapshot(serverSnapshot).catch((error) =>
    console.warn('[Grocery Widget] Failed to publish snapshot:', error),
  );
  return cacheServerGrocerySnapshot(confirmedSnapshot(serverSnapshot), lease);
}

type FreshSnapshot = GrocerySnapshot & { serverConfirmedAt?: string; freshness?: 'confirmed' | 'offline' | 'stale' };

function confirmedSnapshot(snapshot: GrocerySnapshot): FreshSnapshot {
  return { ...snapshot, serverConfirmedAt: new Date().toISOString(), freshness: 'confirmed' };
}

function useSnapshotQuery(isSignedIn: boolean) {
  const { isApiReachable } = useNetworkStatus();
  const query = useQuery<FreshSnapshot>({
    queryKey: groceryKeys.snapshot(),
    queryFn: () =>
      serializeGroceryMutation(async () => {
        const lease = getGroceryStorageLease();
        if (isApiReachable === false) {
          const cached = await getCachedGrocerySnapshot(lease);
          if (cached) return { ...cached, freshness: 'offline' as const };
          throw new Error('Your grocery list has not been saved for offline use yet.');
        }
        try {
          return await fetchAndCacheSnapshot(lease);
        } catch (error) {
          const cached = await getCachedGrocerySnapshot(lease);
          if (cached) return { ...cached, freshness: 'stale' as const };
          throw error;
        }
      }),
    enabled: isSignedIn,
    staleTime: 10_000,
    retry: 2,
    refetchOnReconnect: true,
    refetchOnMount: 'always',
  });
  return { ...query, serverConfirmedAt: query.data?.serverConfirmedAt, freshness: isApiReachable === false ? 'offline' : query.isFetching ? 'checking' : query.data?.freshness ?? 'checking' };
}

export function useGroceryList(includeChecked = true, isSignedIn = true) {
  const query = useSnapshotQuery(isSignedIn);
  return {
    ...query,
    data: query.data
      ? includeChecked
        ? query.data.items
        : query.data.items.filter((item) => !item.checked)
      : undefined,
  };
}

export function useGroceryCount(isSignedIn = true) {
  const query = useSnapshotQuery(isSignedIn);
  return {
    ...query,
    data: query.data
      ? { total: query.data.total, checked: query.data.checked, unchecked: query.data.unchecked }
      : undefined,
  };
}

/** This phone is putting a meal plan's ingredients on the list. */
export function useGroceriesOnTheWay(): boolean {
  return useIsMutating({ mutationKey: PLAN_TO_GROCERY_KEY }) > 0;
}

export function useGroceryListInfo(isSignedIn = true) {
  const query = useSnapshotQuery(isSignedIn);
  return { ...query, data: query.data?.list, accountScopeId: query.data?.account_scope_id };
}

async function baseSnapshot(
  queryClient: ReturnType<typeof useQueryClient>,
  confirmedOffline: boolean,
  lease: GroceryStorageLease,
): Promise<GrocerySnapshot> {
  const memory = queryClient.getQueryData<GrocerySnapshot>(groceryKeys.snapshot());
  if (memory) return memory;
  const cached = await getCachedGrocerySnapshot(lease);
  if (cached) return cached;
  if (confirmedOffline) throw new Error('Open your grocery list online before editing it offline.');
  const snapshot = await fetchAndCacheSnapshot(lease);
  queryClient.setQueryData(groceryKeys.snapshot(), snapshot);
  return snapshot;
}

async function commitMutations(
  queryClient: ReturnType<typeof useQueryClient>,
  confirmedOffline: boolean,
  lease: GroceryStorageLease,
  prepare: (snapshot: GrocerySnapshot) => GroceryMutationRequest[],
): Promise<GrocerySnapshot & { syncStatus: 'confirmed' | 'queued' }> {
  const owner = recipeScope();
  return serializeGroceryMutation(async () => {
    assertRecipeScope(owner);
    assertGroceryStorageLease(lease);
    let snapshot = await baseSnapshot(queryClient, confirmedOffline, lease);
    assertRecipeScope(owner);
    assertGroceryStorageLease(lease);
    const mutations = prepare(snapshot);
    if (mutations.length === 0) return { ...snapshot, syncStatus: 'queued' };

    for (const mutation of mutations) {
      noteOwnGroceryChange(mutation);
      await addToSyncQueue(mutation, lease);
      snapshot = applyOptimisticGroceryMutation(snapshot, mutation);
      await cacheGrocerySnapshot(snapshot, lease);
      queryClient.setQueryData(groceryKeys.snapshot(), snapshot);
    }
    await queryClient.invalidateQueries({ queryKey: groceryKeys.pending() });

    if (confirmedOffline) return { ...snapshot, syncStatus: 'queued' };

    // Send older queued changes first. Otherwise an Undo could reach the
    // server before the check it reverses, which would then replay over it.
    const ownIds = new Set(mutations.map((mutation) => mutation.mutation_id));
    const queued = (await getPendingSyncQueue(lease)).map((entry) => entry.mutation);
    assertGroceryStorageLease(lease);
    const outbox = [
      ...queued.filter((mutation) => mutation.list_id === snapshot.list.id && !ownIds.has(mutation.mutation_id)),
      ...mutations,
    ];

    for (const [index, mutation] of outbox.entries()) {
      try {
        const response = await sendGroceryMutationWithRetry(mutation, (request) =>
          api.syncGroceryMutation(request, () => assertGroceryStorageLease(lease)),
        );
        assertGroceryStorageLease(lease);
        void publishConfirmedGrocerySnapshot(response.snapshot).catch((error) =>
          console.warn('[Grocery Widget] Failed to publish mutation:', error),
        );
        await removeFromSyncQueue(mutation.mutation_id, lease);
        snapshot = outbox
          .slice(index + 1)
          .reduce(
            (current, pending) => applyOptimisticGroceryMutation(current, pending),
            confirmedSnapshot(response.snapshot),
          );
        await cacheGrocerySnapshot(snapshot, lease);
        queryClient.setQueryData(groceryKeys.snapshot(), snapshot);
      } catch (error) {
        if (isRetryableGroceryError(error)) return { ...snapshot, syncStatus: 'queued' };
        await removeFromSyncQueue(mutation.mutation_id, lease);
        takeBackOwnGroceryChange(mutation);
        try {
          const serverSnapshot = await fetchAndCacheSnapshot(lease);
          snapshot = outbox
            .slice(index + 1)
            .reduce(
              (current, pending) => applyOptimisticGroceryMutation(current, pending),
              serverSnapshot,
            );
          await cacheGrocerySnapshot(snapshot, lease);
          queryClient.setQueryData(groceryKeys.snapshot(), snapshot);
        } catch {
          // The queued mutation was rejected permanently; retain the last safe snapshot.
        }
        // An older change the server refused is dropped as the sync loop
        // drops it; only a refusal of this request fails it.
        if (ownIds.has(mutation.mutation_id)) throw error;
      }
    }
    await queryClient.invalidateQueries({ queryKey: groceryKeys.pending() });
    return { ...snapshot, syncStatus: 'confirmed' };
  });
}

function useDurableMutation<T>(
  prepare: (snapshot: GrocerySnapshot, variables: T) => GroceryMutationRequest[],
) {
  const queryClient = useQueryClient();
  const { isApiReachable } = useNetworkStatus();
  return useMutation({
    mutationFn: (variables: T) => {
      const lease = getGroceryStorageLease();
      return commitMutations(queryClient, isApiReachable === false, lease, (snapshot) =>
        prepare(snapshot, variables),
      );
    },
    retry: 0,
  });
}

export function useAddGroceryItem() {
  return useDurableMutation<GroceryItemCreate>((snapshot, item) => [
    createAddMutation(snapshot.list.id, item),
  ]);
}

export function useAddFromRecipe() {
  return useDurableMutation<{
    recipeId: string;
    recipeTitle: string;
    ingredients: Ingredient[];
  }>((snapshot, { recipeId, recipeTitle, ingredients }) =>
    // Last first: the list shows the newest on top, so this leaves it in the recipe's own order.
    combineGroceryLines(ingredients.map(ingredientToGroceryItem)).reverse().map((line) =>
      createAddMutation(snapshot.list.id, {
        ...line,
        recipe_id: recipeId,
        recipe_title: recipeTitle,
      }),
    ),
  );
}

export function useToggleGroceryItem() {
  return useDurableMutation<{ id: string; checked: boolean }>((snapshot, { id, checked }) => [
    createCheckedMutation(snapshot.list.id, id, checked),
  ]);
}

export function useUpdateGroceryItem() {
  return useDurableMutation<{ id: string; changes: GroceryItemChanges }>(
    (snapshot, { id, changes }) => [createUpdateMutation(snapshot.list.id, id, changes)],
  );
}

export function useDeleteGroceryItem() {
  return useDurableMutation<string>((snapshot, id) => [
    createDeleteMutation(snapshot.list.id, id),
  ]);
}

/** Undo was asked for on a list this phone is no longer using. */
export class GroceryListChangedError extends Error {
  constructor() {
    super('grocery_list_changed');
  }
}

/**
 * Undo for a deleted item. Deletes are final on the server, so the item comes
 * back as a new one with the same details, recipe and checked state. It only
 * comes back to the account and list it was deleted from.
 */
export function useRestoreGroceryItem() {
  return useDurableMutation<{ item: GroceryItem; accountScopeId: string; listId: string }>((snapshot, { item, accountScopeId, listId }) => {
    if (snapshot.account_scope_id !== accountScopeId || snapshot.list.id !== listId) throw new GroceryListChangedError();
    const add = createAddMutation(snapshot.list.id, {
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
      notes: item.notes,
      recipe_id: item.recipe_id,
      recipe_title: item.recipe_title,
    });
    // It takes its old seat back instead of arriving as something new.
    ownGroceryChanges.returned.set(add.item_id, item.id);
    return item.checked ? [add, createCheckedMutation(snapshot.list.id, add.item_id, true)] : [add];
  });
}

export function useDeleteGroceryItems() {
  return useDurableMutation<string[]>((snapshot, ids) =>
    ids.map((id) => createDeleteMutation(snapshot.list.id, id)),
  );
}

export function useClearCheckedItems() {
  return useDurableMutation<void>((snapshot) =>
    snapshot.items
      .filter((item) => item.checked)
      .map((item) => createDeleteMutation(snapshot.list.id, item.id)),
  );
}

export function useClearAllItems() {
  return useDurableMutation<void>((snapshot) =>
    snapshot.items.map((item) => createDeleteMutation(snapshot.list.id, item.id)),
  );
}

export interface SyncResult {
  synced: number;
  failed: number;
  failedItems: string[];
}

export function useGrocerySync(enabled = true) {
  const queryClient = useQueryClient();
  const { isOnline } = useNetworkStatus();
  const [lastSyncResult, setLastSyncResult] = useState<SyncResult | null>(null);
  const syncingRef = useRef<Promise<SyncResult> | null>(null);

  const creationScope = recipeScope();
  const syncPendingChanges = useCallback(async (): Promise<SyncResult> => {
    assertRecipeScope(creationScope);
    if (syncingRef.current) return syncingRef.current;
    const sync = serializeGroceryMutation(async () => {
      assertRecipeScope(creationScope);
      const result: SyncResult = { synced: 0, failed: 0, failedItems: [] };
      if (!enabled || !isOnline) return result;
      const lease = getGroceryStorageLease();
      const queued = await getPendingSyncQueue(lease);
      assertRecipeScope(creationScope);
      let serverSnapshot: GrocerySnapshot;
      try {
        serverSnapshot = confirmedSnapshot(await api.getGrocerySnapshot());
        assertGroceryStorageLease(lease);
        void publishConfirmedGrocerySnapshot(serverSnapshot).catch((error) =>
          console.warn('[Grocery Widget] Failed to publish synchronization:', error),
        );
      } catch {
        if (queued.length > 0) {
          result.failed = queued.length;
          result.failedItems.push('The grocery service is unavailable');
          setLastSyncResult(result);
        }
        return result;
      }
      if (queued.length === 0) {
        await cacheGrocerySnapshot(serverSnapshot, lease);
        queryClient.setQueryData(groceryKeys.snapshot(), serverSnapshot);
        return result;
      }

      if (queued.some((entry) => entry.mutation.list_id !== serverSnapshot.list.id)) {
        await cacheGrocerySnapshot(serverSnapshot, lease);
        queryClient.setQueryData(groceryKeys.snapshot(), serverSnapshot);
        result.failed = queued.length;
        result.failedItems.push('Your active grocery list changed');
        setLastSyncResult(result);
        return result;
      }

      let displayedSnapshot = queued.reduce(
        (current, entry) => applyOptimisticGroceryMutation(current, entry.mutation),
        serverSnapshot,
      );
      await cacheGrocerySnapshot(displayedSnapshot, lease);
      queryClient.setQueryData(groceryKeys.snapshot(), displayedSnapshot);

      for (const [index, entry] of queued.entries()) {
        try {
          const response = await sendGroceryMutationWithRetry(entry.mutation, (request) =>
            api.syncGroceryMutation(request, () => { assertRecipeScope(creationScope); assertGroceryStorageLease(lease); }),
          );
          assertGroceryStorageLease(lease);
          serverSnapshot = confirmedSnapshot(response.snapshot);
          assertGroceryStorageLease(lease);
        void publishConfirmedGrocerySnapshot(serverSnapshot).catch((error) =>
            console.warn('[Grocery Widget] Failed to publish queued mutation:', error),
          );
          await removeFromSyncQueue(entry.mutation.mutation_id, lease);
          displayedSnapshot = queued
            .slice(index + 1)
            .reduce(
              (current, pending) =>
                applyOptimisticGroceryMutation(current, pending.mutation),
              serverSnapshot,
            );
          await cacheGrocerySnapshot(displayedSnapshot, lease);
          queryClient.setQueryData(groceryKeys.snapshot(), displayedSnapshot);
          result.synced += 1;
        } catch (error) {
          result.failed += 1;
          result.failedItems.push(entry.mutation.operation);
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (isRetryableGroceryError(error)) break;
          if (status !== undefined) {
            await removeFromSyncQueue(entry.mutation.mutation_id, lease);
            takeBackOwnGroceryChange(entry.mutation);
            displayedSnapshot = queued
              .slice(index + 1)
              .reduce(
                (current, pending) =>
                  applyOptimisticGroceryMutation(current, pending.mutation),
                serverSnapshot,
              );
            await cacheGrocerySnapshot(displayedSnapshot, lease);
            queryClient.setQueryData(groceryKeys.snapshot(), displayedSnapshot);
          }
        }
      }
      await queryClient.invalidateQueries({ queryKey: groceryKeys.pending() });
      setLastSyncResult(result);
      return result;
    });
    syncingRef.current = sync;
    try {
      return await sync;
    } finally {
      syncingRef.current = null;
    }
  }, [enabled, isOnline, queryClient, creationScope]);

  useOnlineCallback(() => {
    void syncPendingChanges().catch((error) =>
      console.warn('[Grocery Sync] Failed to start synchronization:', error),
    );
  });
  useEffect(() => {
    if (enabled && isOnline) {
      void Promise.resolve().then(() => hasPendingSync(getGroceryStorageLease())).then((pending) => {
        if (pending) {
          void syncPendingChanges().catch((error) =>
            console.warn('[Grocery Sync] Failed to start synchronization:', error),
          );
        }
      }).catch((error) => console.warn('[Grocery Sync] Could not check pending changes:', error));
    }
  }, [enabled, isOnline, syncPendingChanges]);

  return {
    syncPendingChanges,
    lastSyncResult,
    clearSyncResult: () => setLastSyncResult(null),
  };
}

export function usePendingGrocerySync(enabled = true) {
  const { isOnline } = useNetworkStatus();
  return useQuery({
    queryKey: groceryKeys.pending(),
    queryFn: () => hasPendingSync(getGroceryStorageLease()),
    enabled,
    refetchInterval: !isOnline ? 5_000 : false,
  });
}

export function useCreateGroceryInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => {
      const lease = getGroceryStorageLease();
      return api.createGroceryInvite(() => assertGroceryStorageLease(lease));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: groceryKeys.snapshot() });
      queryClient.invalidateQueries({ queryKey: pantryKeys.all });
    },
  });
}

export function useInvitePreview(code: string, enabled = true) {
  return useQuery({
    queryKey: ['grocery', 'invite', code],
    queryFn: () => api.getInvitePreview(code),
    enabled: enabled && !!code,
    staleTime: 60_000,
  });
}

function useMembershipMutation<T>(
  mutationFn: (variables: T, requestGuard: () => void) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: T) => {
      const lease = getGroceryStorageLease();
      return serializeGroceryMutation(async () => {
        assertGroceryStorageLease(lease);
        const result = await mutationFn(variables, () =>
          assertGroceryStorageLease(lease),
        );
        await clearActiveGroceryScope(lease);
        return result;
      });
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: groceryKeys.all });
      queryClient.removeQueries({ queryKey: pantryKeys.all });
      await queryClient.invalidateQueries({ queryKey: groceryKeys.snapshot() });
      requestGroceryWidgetRefresh();
    },
  });
}

export function useJoinGroceryList() {
  return useMembershipMutation<string>((code, guard) => api.joinGroceryList(code, guard));
}

export function useLeaveGroceryList() {
  return useMembershipMutation<void>((_variables, guard) => api.leaveGroceryList(guard));
}

export function useRemoveGroceryMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => {
      const lease = getGroceryStorageLease();
      return api.removeGroceryListMember(userId, () =>
        assertGroceryStorageLease(lease),
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: groceryKeys.snapshot() }),
  });
}
