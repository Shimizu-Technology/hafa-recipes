import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { importPreferences } from '@/lib/importPreferences';
import { newRecipesStartPublic } from '@/lib/recipeDefaults';
import { useRecipeDefaults } from './useRecipeDefaults';

export function useImportPreferences(ownerId: string | null) {
  const getSnapshot = useCallback(() => importPreferences.snapshot(ownerId), [ownerId]);
  const preferences = useSyncExternalStore(importPreferences.subscribe, getSnapshot);
  const account = useRecipeDefaults(ownerId);
  useEffect(() => { if (ownerId) void importPreferences.hydrate(ownerId); }, [ownerId]);
  return {
    ...preferences,
    // Visibility comes from the account setting; this phone keeps only the cost-estimate location. Signed out or
    // still loading, nothing starts Public: a share taken before sign-in mustn't publish for someone who chose Private.
    isPublic: Boolean(ownerId) && preferences.ready && account.settled && newRecipesStartPublic(account.defaults, preferences),
    ready: preferences.ready && account.settled,
    update: useCallback(async (patch: { location?: string }) => {
      if (!ownerId) return;
      await importPreferences.update(ownerId, patch);
    }, [ownerId]),
  };
}
