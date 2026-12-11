import { useAuth } from "@clerk/expo";
import { useOfflineAccount } from "./offline-account";

/** Thrown in place of a token: the API client reads it as being offline (status 0), so queued results wait. */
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
