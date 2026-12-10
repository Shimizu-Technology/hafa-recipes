import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { SecretStorage } from "./vault";

const webMemory = new Map<string, string>();
/** Where Baby keeps its keys and vault manifests: this phone's Keychain/Keystore, or memory on web. */
export const secret: SecretStorage =
  Platform.OS === "web"
    ? {
        getItemAsync: async (k) => webMemory.get(k) ?? null,
        setItemAsync: async (k, v) => {
          webMemory.set(k, v);
        },
        deleteItemAsync: async (k) => {
          webMemory.delete(k);
        },
      }
    : {
        getItemAsync: SecureStore.getItemAsync,
        setItemAsync: (k, v) =>
          SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
        deleteItemAsync: SecureStore.deleteItemAsync,
      };
