import { Alert } from "react-native";
import { useState } from "react";
import { signInAgainNotice } from "../lib/auth-recovery";
import { revokeShareSession } from "@/lib/share-session-state";
import { useBaby } from "@/lib/context";
import { confirmAccountDeletion } from "@/lib/account-deletion";
import { messageFor } from "@/lib/models";
import { confirmSignOut, removedWarning, waitingShareCount } from "@/lib/waiting-shares";
import { deviceWorkCount } from "@/lib/outbox";
import { careTapCount } from "@/lib/care-widget";
import { Button, Empty, Loading, Notice, Screen } from "./ui";
export function AccountGate({ children }: { children: React.ReactNode }) {
  const b = useBaby(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }
  async function deleteAccount() {
    await revokeShareSession();
    await b.api.deleteAccount();
    await b.signOut();
  }
  if (b.needsSignIn && (!b.ready || !b.state.bootstrap || b.state.bootstrap.active === false))
    return (
      <Screen title="Your sign-in needs attention">
        <Notice>{signInAgainNotice}</Notice>
        {!!error && <Notice error>{error}</Notice>}
        <Button title="Sign in again" busy={busy} onPress={() => void run(b.signInAgain)} />
      </Screen>
    );
  if (!b.ready || !b.state.bootstrap)
    return (
      <Screen title="A little room to remember">
        <Loading />
        {!!b.error && <Notice error>{b.error}</Notice>}
        <Button title="Try again" secondary onPress={() => void b.refresh()} />
        <Button title="Sign out" variant="ghost" onPress={async () => {
          // What needs recovery is still on this phone, and a sign-out clears it.
          // A failed vault read cannot tell us whether this phone has work. Warn on every error.
          const waiting = await waitingShareCount();
          // An unreadable widget queue (null) warns too.
          if (!b.error && !deviceWorkCount(b.state) && careTapCount(b.owner) === 0 && !waiting) return void b.signOut();
          Alert.alert("Sign out and clear this phone?", `${waiting ? removedWarning(waiting) + " " : ""}Changes that haven’t sent are saved here, and signing out removes them. Update Håfa Baby first if you can: that usually opens them again.`, [
            { text: "Keep them", style: "cancel" },
            { text: "Sign out and clear", style: "destructive", onPress: () => void b.signOut() },
          ]);
        }} />
      </Screen>
    );
  if (b.state.bootstrap.active === false)
    return (
      <Screen title="Your space is cleared">
        <Empty
          title="Start fresh when you’re ready"
          body="Your previous Baby data was removed. Older offline changes will not be uploaded."
          action={<Button title="Start a new Baby space" onPress={() => void b.enroll()} />}
        />
        <Button secondary title="Sign out" onPress={() => void confirmSignOut(() => void b.signOut())} />
        {!!error && <Notice error>{error}</Notice>}
        <Button
          title="Delete my entire Håfa account"
          variant="ghost"
          busy={busy}
          onPress={() => void waitingShareCount().then((waiting) => confirmAccountDeletion(() => void run(deleteAccount), waiting ? removedWarning(waiting) : undefined))}
        />
      </Screen>
    );
  return children;
}
