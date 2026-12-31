import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@clerk/expo';
import { useNetInfo } from '@react-native-community/netinfo';
import { useOfflineLease } from '@/hooks/useOfflineLease';
import { offlineRecipes } from '@/lib/offlineRecipes';

const NONE: ReadonlySet<string> = new Set();

/** Which Library recipes have a copy on this phone, and whether the phone has lost its connection. */
export function useLibraryOffline(active: boolean): { ids: ReadonlySet<string>; failed: boolean; disconnected: boolean } {
  const { userId } = useAuth();
  const lease = useOfflineLease(userId);
  const version = useSyncExternalStore(offlineRecipes.subscribe, offlineRecipes.version, offlineRecipes.version);
  const { isConnected } = useNetInfo();
  const scope = lease ? `${lease.owner}:${lease.generation}:${lease.epoch}` : null;
  const [copies, setCopies] = useState<{ scope: string | null; ids: ReadonlySet<string>; failed: boolean }>({ scope: null, ids: NONE, failed: false });
  useEffect(() => {
    let current = true;
    if (lease) void offlineRecipes.list(lease)
      .then(rows => { if (current) setCopies({ scope, ids: new Set(rows.map(row => row.recipe.id)), failed: false }); })
      .catch(() => { if (current) setCopies({ scope, ids: NONE, failed: true }); });
    return () => { current = false; };
  }, [scope, active, version]);
  // Never the last account's copies while this one's are being read.
  const own = scope !== null && copies.scope === scope;
  return { ids: own ? copies.ids : NONE, failed: own && copies.failed, disconnected: isConnected === false };
}
