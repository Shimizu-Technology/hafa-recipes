import AsyncStorage from "@react-native-async-storage/async-storage";
import { erasePrivateDeviceData } from "./private-device";
import { createLogoutRecovery } from "./logout-recovery";
import { createVerifiedIdentityCache } from "./enrollment-bootstrap";
import { bindNativeShareAccount, revokeNativeSharing } from "./native-share-session";
import { discardCaptures } from "@/modules/hafa-workouts-share/src";

const identities = createVerifiedIdentityCache(AsyncStorage);
export const logoutRecovery = createLogoutRecovery({
  storage: AsyncStorage,
  cleanup: async (owner, binding) => {
    // A failed unbind must not leave the import capability usable; report it once revocation ran.
    let unbound: unknown;
    await bindNativeShareAccount(null).catch((error: unknown) => { unbound = error ?? Error("Could not clear the share account."); });
    await revokeNativeSharing();
    if (unbound) throw unbound;
    await discardCaptures(owner); await erasePrivateDeviceData(owner, binding, true);
  },
  owner: async (binding) => (await identities.load(binding))?.id ?? null,
});
