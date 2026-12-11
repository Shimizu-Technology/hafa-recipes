import { useFirstForeground } from "@/lib/use-first-foreground";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { fonts } from "@/constants/theme";
import { fontFiles } from "@/lib/font-files";
import { RemindersProvider } from "@/components/reminders-provider";
import { router, useSegments } from "expo-router";
import { pendingShare } from "@/lib/sharing";
import { ShareIntentProvider } from "expo-share-intent";
import { ShareCapture } from "@/components/share-capture";
import { NativeShareAccountGuard } from "@/components/native-share-session";
import { DamagedCleanupRecordError, recoverPrivateDeviceCleanup } from "@/lib/private-device";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClerkProvider, useAuth, useClerk } from "@clerk/expo";
import { clerkTokenCache as tokenCache } from "@/lib/clerk-token-cache";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, View, Platform, AppState } from "react-native";
import { configuration, checkAuthConfiguration } from "@/lib/config";
import { TrainingProvider } from "@/lib/context";
import { Screen, Copy, Notice, Button, IconButton, ToastProvider, useColors, useToast } from "@/components/ui";
import { LogoutRecoveryBoundary } from "@/components/logout-recovery-boundary";
import { SignupGate } from "@/components/signup-gate";
import { AccountIdentityProvider } from "@/components/account-identity";
import { logoutRecovery } from "@/lib/logout-recovery-native";
import { logoutBinding, clearLogoutQueries } from "@/lib/logout-recovery";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { OfflineAccount, beforeReload, createReconnectPace, offlineWaitMs, reconnectEveryMs, signInReachable, useSignInState, type OfflineSession, type ReconnectPace } from "@/lib/offline-account";
import { secret, signInInstance } from "@/lib/signed-in-store";
import { OfflineFrame } from "@/components/offline-banner";

void SplashScreen.preventAutoHideAsync();

export const unstable_settings = { anchor: "(tabs)" };

// Screens share cached reads for 30 seconds instead of refetching on every mount.
// Saves still invalidate or refetch the data they change.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } });
type Reload = { retry: (resume: boolean) => void; resume: boolean; pace: ReconnectPace };
function AccountLogoutRecovery(reload: Reload) {
  // Clerk's own answer, above offline mode: while it hasn't loaded nothing is checked, and none starts. The saved account
  // offline never has a sign-out waiting here (it wouldn't have opened).
  const { isLoaded, userId, sessionId } = useAuth();
  const clerk = useClerk();
  const cache = useQueryClient();
  return <LogoutRecoveryBoundary
    controller={logoutRecovery}
    auth={{ loaded: isLoaded, subject: userId ?? null, sessionId: sessionId ?? null,
      binding: userId ? logoutBinding(configuration.clerkEnvironment, configuration.clerkKey, userId) : null }}
    signOut={(options) => clerk.signOut(options)}
    clearPrivate={(record) => clearLogoutQueries(cache, record)}
    renderRecovery={({ checking, loading, busy, error, retry }) => <Screen title={checking ? "Checking your account" : "Finish signing out"}>
      <Copy>{checking ? "Checking this device for account recovery before opening private training." :
        "Your server account was deleted. Private training stays closed while this device finishes cleanup and sign-out. Retrying does not delete the account again."}</Copy>
      {!!error && <Notice error>{error}</Notice>}
      {loading ? <ActivityIndicator accessibilityLabel="Checking account recovery" /> :
        <Button title="Retry cleanup and sign-out" busy={busy} onPress={retry} />}
    </Screen>}
  ><Routes {...reload} /></LogoutRecoveryBoundary>;
}
/** Clerk loads once per provider. `retry` makes a new one; `resume` reopens offline at once while it loads, not after the wait. */
export function Routes({ retry, resume, pace }: Reload) {
  const auth = useAuth(), clerk = useClerk(), c = useColors(), toast = useToast(),
    signIn = useSignInState(auth, secret, AsyncStorage, signInInstance, resume ? 0 : offlineWaitMs);
  const offline = signIn.kind === "offline" ? signIn.account : null,
    settlers = useRef(new Set<{ pending: () => Promise<unknown>; busy?: () => boolean }>()).current,
    session = useMemo<OfflineSession | null>(() => offline && {
      account: offline,
      settles: (pending, busy) => {
        const entry = { pending, busy };
        settlers.add(entry);
        return () => { settlers.delete(entry); };
      },
    }, [offline]);
  // A reload reopens the app at Train. Never while a workout is in progress, even on a tab; one it starts by itself also
  // waits until they're on a tab's own page (not a sheet or an editor), so nothing they're in the middle of is closed.
  const segments = useSegments() as string[],
    resting = segments[0] === "(tabs)" && segments.length <= 2,
    deferred = useRef(false), asked = useRef(false), restingNow = useRef(resting), wasResting = useRef(resting);
  restingNow.current = resting;
  // Open offline: when they come back to the app or to a tab, every so often while it's open (all paced), or when they
  // tap the banner, and sign-in answers, Clerk is reloaded. Not while its first load is still trying: that one may yet
  // arrive. Nor once this has closed, Clerk has loaded, or offline has ended meanwhile: there's nothing left to reload.
  const reconnecting = useRef(false), reconnect = useRef(async (_tapped: boolean) => {}), live = useRef(false);
  live.current = !!offline && !auth.isLoaded;
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => { if (auth.isLoaded) pace.loaded(); }, [auth.isLoaded]);
  // Read when asked, after each wait too: they may have started a workout or opened a page meanwhile.
  const putOff = (tapped: boolean) => {
    const working = [...settlers].some(({ busy }) => busy?.());
    if (!working && (tapped || restingNow.current)) return false;
    deferred.current = true;
    // A tap held for the workout is still theirs: it isn't put off by the pace once they're back on a tab.
    if (working && tapped) asked.current = true;
    if (working && tapped) toast("Your workout is still open, so sign-in will reopen after you finish it. It’s saved on this phone.", "info");
    return true;
  };
  reconnect.current = async (tapped) => {
    if (putOff(tapped)) return;
    const fromTap = tapped || asked.current;
    if (reconnecting.current || (clerk as { status?: string }).status === "loading" || (!fromTap && !pace.allows())) return;
    deferred.current = false;
    asked.current = false;
    if (!fromTap) pace.tried();
    reconnecting.current = true;
    try {
      if (!(await signInReachable(configuration.clerkKey)) || !live.current || putOff(tapped)) return;
      if (!(await beforeReload([...settlers].map(({ pending }) => pending)))) {
        toast("Your workout couldn’t be saved, so sign-in wasn’t reopened. It’s still open. Try again in a moment.", "error");
        return;
      }
      if (!live.current || putOff(tapped)) return;
      // A reload it was asked for paces the next check by itself too.
      if (fromTap) pace.tried();
      retry(true);
    } finally {
      reconnecting.current = false;
    }
  };
  useEffect(() => {
    const back = resting && !wasResting.current;
    wasResting.current = resting;
    if (offline && resting && (deferred.current || back)) void reconnect.current(false);
  }, [resting, segments.join("/")]);
  useEffect(() => {
    if (!offline) return;
    const app = AppState.addEventListener("change", (status) => { if (status === "active") void reconnect.current(false); });
    const timer = setInterval(() => { if (AppState.currentState === "active") void reconnect.current(false); }, reconnectEveryMs);
    return () => { app.remove(); clearInterval(timer); };
  }, [!!offline]);
  // Back from offline: what failed to load while it was meanwhile loads again, now with a token.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (offline) wasOffline.current = true;
    else if (auth.isLoaded && wasOffline.current) { wasOffline.current = false; void queryClient.invalidateQueries(); }
  }, [!!offline, auth.isLoaded]);
  // Offline, the saved account stands in for Clerk's until Clerk loads; then Clerk's answer decides, as for any sign-in.
  const isLoaded = !!offline || auth.isLoaded, isSignedIn = offline ? true : auth.isSignedIn,
    userId = offline ? offline.userId : auth.userId, sessionId = offline ? offline.sessionId : auth.sessionId;
  const previousOwner = useRef<string | null>(null);
  useEffect(() => {
    if (previousOwner.current && previousOwner.current !== userId) {
      const previous = previousOwner.current;
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] === previous });
    }
    previousOwner.current = userId ?? null;
    if (isLoaded && isSignedIn && pendingShare())
      router.replace({ pathname: "/shared/[token]", params: { token: pendingShare()! } });
  }, [userId, isLoaded, isSignedIn]);
  if (signIn.kind === "waiting")
    return (
      <View style={{ flex: 1, backgroundColor: c.background, justifyContent: "center" }}>
        <ActivityIndicator color={c.action} accessibilityLabel="Loading your account" />
      </View>
    );
  if (signIn.kind === "unreachable")
    return (
      <Screen title="Can’t reach sign-in right now">
        <Notice>Håfa Workouts couldn’t reach its sign-in service. Nothing on this phone was changed.</Notice>
        <Copy tone="muted">If this keeps happening, close Håfa Workouts and open it again.</Copy>
        <Button title="Try again" variant="secondary" onPress={() => retry(false)} />
      </Screen>
    );
  const stack = (
    <Stack
      initialRouteName="index"
      screenOptions={{ headerShown: false, headerBackTitle: "Back", contentStyle: { backgroundColor: c.background } }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="shared/[token]" />
      <Stack.Screen name="health-rationale" />
      <Stack.Screen name="privacy" />
      <Stack.Screen name="invalid-link" />
      <Stack.Protected guard={!isSignedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={!!isSignedIn}>
        <Stack.Screen name="(tabs)" options={{ title: "Back" }} />
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="profile" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="add" options={{ headerShown: true, title: "Add a workout", presentation: "formSheet", sheetAllowedDetents: [0.5, 1], sheetGrabberVisible: false, headerTintColor: c.text, headerTitleStyle: { color: c.text, fontFamily: fonts.semibold },
          // The centre tab opens this sheet; its header matches the grouped page in light and dark.
          headerStyle: { backgroundColor: c.groupedBackground }, headerShadowVisible: false, contentStyle: { backgroundColor: c.groupedBackground },
          headerRight: () => <IconButton icon="close" label="Close Add" variant="plain" onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/train")} /> }} />
        <Stack.Screen name="extract" />
        <Stack.Screen name="plan" />
        <Stack.Screen name="progress" />
        <Stack.Screen name="legacy-today" />
        <Stack.Screen name="add-workout" />
        <Stack.Screen name="workout/[id]" />
        <Stack.Screen name="discover/[id]" />
        <Stack.Screen name="discover/share" />
        <Stack.Screen name="hafa-apps" />
        <Stack.Screen name="training" />
        <Stack.Screen name="capture" />
        <Stack.Screen name="import/[id]" />
        <Stack.Screen name="edit-workout/[id]" />
        <Stack.Screen name="recover-workout/[id]" />
        {/* Coach opens as a sheet over whatever you were looking at. */}
        <Stack.Screen name="coach" options={{ presentation: "modal" }} />
        <Stack.Screen name="coach-action/[id]" />
        <Stack.Screen name="schedule-once" options={{ presentation: "modal" }} />
        <Stack.Screen name="build-plan" />
        <Stack.Screen name="review-plan" />
        <Stack.Screen name="share" />
        <Stack.Screen name="sharing-links" />
        <Stack.Screen name="reminders" />
        <Stack.Screen name="measurements" />
        <Stack.Screen name="measurement" />
        <Stack.Screen name="collections" />
        <Stack.Screen name="collection/[id]" />
        <Stack.Screen name="organize/[id]" />
        <Stack.Screen name="connections" />
        <Stack.Screen name="recipes-connection" />
        <Stack.Screen name="account-data" />
        <Stack.Screen name="activity-log" />
        <Stack.Screen name="activity" options={{ presentation: "modal" }} />
        <Stack.Screen name="ai-preferences" />
        <Stack.Screen name="session/[id]" />
        <Stack.Screen name="history-progress" />
        <Stack.Screen name="watch-recording" />
        <Stack.Screen name="best-scores" />
        <Stack.Screen name="heart-rate-summaries" />
      </Stack.Protected>
    </Stack>
  );
  const signedIn = isSignedIn ? (
    <SignupGate key={sessionId}><TrainingProvider key={userId}>
      <AccountIdentityProvider>
        <RemindersProvider>
          <ShareCapture />
          {stack}
        </RemindersProvider>
      </AccountIdentityProvider>
    </TrainingProvider></SignupGate>
  ) : (
    stack
  );
  return (
    <OfflineAccount.Provider value={session}>
      <OfflineFrame offline={!!offline} onRetry={() => void reconnect.current(true)}>{signedIn}</OfflineFrame>
    </OfflineAccount.Provider>
  );
}
export default function Root() {
  const foregrounded = useFirstForeground();
  return foregrounded ? <ForegroundRoot /> : null;
}
function ForegroundRoot() {
  // A new ClerkProvider each attempt, so Clerk itself loads again. The old one is unmounted for a commit first: its
  // cleanup is what lets go of the failed instance, and a provider mounted in the same commit would be handed it back.
  const [attempt, setAttempt] = useState({ resume: false, reloading: false });
  const pace = useRef(createReconnectPace()).current;
  useEffect(() => { if (attempt.reloading) setAttempt((now) => ({ ...now, reloading: false })); }, [attempt.reloading]);
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  useEffect(() => { if (fontsLoaded || fontError) void SplashScreen.hideAsync(); }, [fontsLoaded, fontError]);
  const c = useColors();
  const [cleanupReady, setCleanupReady] = useState(false);
  const [cleanupError, setCleanupError] = useState("");
  const [cleanupDamaged, setCleanupDamaged] = useState(false);
  async function recoverCleanup(repairDamaged = false) {
    setCleanupError("");
    try {
      await recoverPrivateDeviceCleanup({ repairDamaged });
      setCleanupDamaged(false);
      setCleanupReady(true);
    } catch (e) {
      const damaged = e instanceof DamagedCleanupRecordError;
      setCleanupDamaged(damaged);
      setCleanupError(damaged ?
        "A device cleanup record is damaged. Finishing cleanup removes this device's data only for the account that was being cleaned up; other accounts and your saved server data are not changed." :
        "Private device cleanup needs another attempt. Your saved server data has not been changed by this recovery.");
    }
  }
  useEffect(() => {
    void recoverCleanup();
  }, []);
  const error = checkAuthConfiguration(
    configuration.clerkKey,
    configuration.clerkEnvironment,
    configuration.environment
  );
  if (!fontsLoaded && !fontError) return null;
  return (
    <SafeAreaProvider>
      <ToastProvider>
      <StatusBar style="auto" />
      {!cleanupReady ? (
        <Screen title="Restoring this device">
          {cleanupError ? (
            <>
              <Notice error>{cleanupError}</Notice>
              <Button
                title={cleanupDamaged ? "Finish device cleanup" : "Retry device cleanup"}
                onPress={() => {
                  void recoverCleanup(cleanupDamaged);
                }}
              />
            </>
          ) : (
            <ActivityIndicator accessibilityLabel="Checking private device cleanup" />
          )}
        </Screen>
      ) : error ? (
        <Screen title="Håfa Workouts">
          <Notice>{error} Ask support for the configured build.</Notice>
          <Copy>One Håfa account for Recipes, Workouts, and Baby. Each app’s data stays separate unless you connect them.</Copy>
        </Screen>
      ) : (
        <ShareIntentProvider
          options={{ resetOnBackground: false, scheme: "hafaworkouts", debug: false, disabled: Platform.OS === "web" }}
        >
          {attempt.reloading ? (
            <View style={{ flex: 1, backgroundColor: c.background, justifyContent: "center" }}>
              <ActivityIndicator color={c.action} accessibilityLabel="Loading your account" />
            </View>
          ) : <ClerkProvider publishableKey={configuration.clerkKey} tokenCache={tokenCache}>
            <QueryClientProvider client={queryClient}>
              <AccountLogoutRecovery resume={attempt.resume} pace={pace} retry={(resume) => setAttempt({ resume, reloading: true })} />
              <NativeShareAccountGuard />
            </QueryClientProvider>
          </ClerkProvider>}
        </ShareIntentProvider>
      )}
      </ToastProvider>
    </SafeAreaProvider>
  );
}
