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
  const { isConnected, isInternetReachable } = useNetInfo();
  const scope = lease ? `${lease.owner}:${lease.generation}:${lease.epoch}` : null;
  const [copies, setCopies] = useState<{ scope: string | null; ids: ReadonlySet<string>; failed: boolean }>({ scope: null, ids: NONE, failed: false });
  useEffect(() => {
    // Copies made while another screen is open are read once Library is back.
    if (!lease || !active) return;
    let current = true;
    void offlineRecipes.ids(lease)
      .then(ids => { if (current) setCopies(previous => previous.scope === scope && !previous.failed && previous.ids.size === ids.length && ids.every(id => previous.ids.has(id))
        ? previous : { scope, ids: new Set(ids), failed: false }); })
      .catch(() => { if (current) setCopies({ scope, ids: NONE, failed: true }); });
    return () => { current = false; };
  }, [scope, active, version]);
  // Never the last account's copies while this one's are being read.
  const own = scope !== null && copies.scope === scope;
  // The same rule the recipe page uses to open a copy: Wi-Fi without internet counts, "not known yet" doesn't.
  return { ids: own ? copies.ids : NONE, failed: own && copies.failed, disconnected: isConnected === false || (isConnected === true && isInternetReachable === false) };
}
