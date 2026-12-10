import * as SecureStore from "expo-secure-store";
import { configuration } from "./config";
import { createSignedInRecord } from "./offline-account";

/** Where the account last signed in here is kept: the Keychain, readable before Clerk has loaded. */
export const secret = {
  getItemAsync: (key: string) => SecureStore.getItemAsync(key),
  setItemAsync: (key: string, value: string) =>
    SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK }),
  deleteItemAsync: (key: string) => SecureStore.deleteItemAsync(key),
};
export const signInInstance = `${configuration.clerkEnvironment}:${configuration.clerkKey}`;
/** First at every sign-out, so one left half done never opens offline. */
export const forgetSignedIn = () => createSignedInRecord(secret, signInInstance).clear();
