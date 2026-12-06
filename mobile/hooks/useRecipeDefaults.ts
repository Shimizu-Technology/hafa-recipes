import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { importPreferences } from '@/lib/importPreferences';
import { deviceChoiceToMove, type DefaultVisibility } from '@/lib/recipeDefaults';

export const recipeDefaultsKey = (ownerId: string | null) => ['recipeDefaults', ownerId] as const;

/** The account's "New recipes start as" setting, shared by every phone and the web. */
export function useRecipeDefaults(ownerId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: recipeDefaultsKey(ownerId),
    queryFn: () => api.getRecipeDefaults(),
    enabled: Boolean(ownerId),
    staleTime: 5 * 60_000,
    // Offline, fall back at once to the copy this phone keeps (useSyncRecipeDefaults), then public.
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: ({ visibility, onlyIfUnset }: { visibility: DefaultVisibility; onlyIfUnset?: boolean; owner: string | null }) =>
      api.updateRecipeDefaults(visibility, { onlyIfUnset }),
    // The account that asked, even if another one signed in before the reply.
    onSuccess: (defaults, { owner }) => queryClient.setQueryData(recipeDefaultsKey(owner), defaults),
  });
  const { mutateAsync } = mutation;
  const save = useCallback(
    (input: { visibility: DefaultVisibility; onlyIfUnset?: boolean }) => mutateAsync({ ...input, owner: ownerId }),
    [mutateAsync, ownerId],
  );
  return {
    defaults: query.data,
    settled: !ownerId || query.isSuccess || query.isError,
    save,
    isSaving: mutation.isPending,
  };
}

/**
 * Keep this phone and the account in step. After the update, this phone's old explicit choice moves to an account
 * that doesn't have one yet. Once the account has a choice, the phone keeps a copy so new recipes start right offline.
 */
export function useSyncRecipeDefaults(ownerId: string | null) {
  const { defaults, save } = useRecipeDefaults(ownerId);
  const device = useSyncExternalStore(importPreferences.subscribe, () => importPreferences.snapshot(ownerId));
  const attempted = useRef<string | null>(null);
  useEffect(() => { if (ownerId) void importPreferences.hydrate(ownerId); }, [ownerId]);
  useEffect(() => {
    if (!ownerId || !device.ready) return;
    if (defaults?.chosen) {
      const isPublic = defaults.default_visibility === 'public';
      if (!device.hasExplicitVisibility || device.isPublic !== isPublic) void importPreferences.update(ownerId, { isPublic }).catch(() => undefined);
      return;
    }
    const choice = deviceChoiceToMove(defaults, device);
    if (!choice || attempted.current === ownerId) return;
    attempted.current = ownerId;
    // The server ignores this if another phone or the web chose first. A failure retries next launch.
    void save({ visibility: choice, onlyIfUnset: true }).catch(() => undefined);
  }, [ownerId, defaults, device, save]);
}
