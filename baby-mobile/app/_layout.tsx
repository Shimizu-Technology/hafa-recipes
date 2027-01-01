import { ClerkProvider, useAuth, useClerk } from "@clerk/expo";
import { Stack, ThemeProvider, DarkTheme, DefaultTheme, useSegments } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, useColorScheme } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { ShareIntentProvider } from "expo-share-intent";
import { configuration, checkAuthConfiguration } from "@/lib/config";
import { clerkTokenCache } from "@/lib/clerk-token-cache";
import { BabyProvider } from "@/lib/context";
import { secret } from "@/lib/device-secret";
import { OfflineAccount, beforeReload, createReconnectPace, offlineWaitMs, signInReachable, useSignInState, type OfflineSession, type ReconnectPace } from "@/lib/offline-account";
import { OfflineFrame } from "@/components/offline-banner";
import { SignupGate } from "@/components/signup-gate";
import { AccountGate } from "@/components/account-gate";
import { SpaceBoundary } from "@/components/space-boundary";
import { NotificationResponseHandler } from "@/components/notification-response-handler";
import { LaborAlertWatcher } from "@/components/labor-alert-watcher";
import { NewsRunner } from "../components/news-runner";
import { HeldDeletes } from "../components/record-menu";
import { BirthSyncRunner } from "@/components/birth-sync-runner";
import { ShareSessionGuard } from "@/lib/use-share-session";
import { StockShareBoundary } from "@/components/stock-share-boundary";
import { ShareCapture } from "@/components/share-capture";
import { OrganizeRunner } from "../components/organize-waiting";
import { Button, Copy, Loading, Notice, Screen, ToastProvider, NativeHeaderContext, fonts, palettes, useColors, useToast } from "@/components/ui";
import { fontFiles } from "@/lib/fonts";
import { sweepDictation } from "../lib/dictation-fs";

// The sand splash stays up until Newsreader and DM Sans are ready, so the first frame is already in Soft.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
/** Clerk loads once per provider. `retry` makes a new one; `resume` reopens offline at once while it loads, not after the wait. */
export function Routes({ retry, resume, pace }: { retry: (resume: boolean) => void; resume: boolean; pace: ReconnectPace }) {
  const auth = useAuth(), clerk = useClerk(),
    { state: signIn, end } = useSignInState(auth, secret, `${configuration.clerkEnvironment}:${configuration.clerkKey}`, resume ? 0 : offlineWaitMs),
    c = useColors();
  const offline = signIn.kind === "offline" ? signIn.account : null,
    settlers = useRef(new Set<() => Promise<unknown>>()).current, flushers = useRef(new Set<() => Promise<unknown>>()).current,
    session = useMemo<OfflineSession | null>(() => offline && {
      account: offline, end,
      settles: (pending) => { settlers.add(pending); return () => { settlers.delete(pending); }; },
      flushes: (save) => {
        flushers.add(save);
        // The last editor closed: a reload put off for it goes now.
        return () => { flushers.delete(save); if (!flushers.size && deferred.current && live.current) void reconnect.current(false); };
      },
    }, [offline]);
  // A reload reopens the app at Today: one it starts by itself waits until she's on a tab's own page (not Ask's chat),
  // with no editor open, so nothing she's in the middle of (a log, a timer, words) is closed under her.
  const segments = useSegments() as string[],
    resting = segments[0] === "(tabs)" && segments.length <= 2 && segments[1] !== "ask",
    deferred = useRef(false), restingNow = useRef(resting), toast = useToast();
  restingNow.current = resting;
  // Open offline: when she comes back to the app, the phone's network comes back (both paced), or she taps the banner,
  // and sign-in answers, Clerk is reloaded. Not while its first load is still trying: that one may yet arrive. Nor once
  // this has closed, Clerk has loaded, or offline has ended meanwhile: there's nothing left to reload.
  const reconnecting = useRef(false), reconnect = useRef(async (_tapped: boolean) => {}), live = useRef(false);
  live.current = !!offline && !auth.isLoaded;
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => { if (auth.isLoaded) pace.loaded(); }, [auth.isLoaded]);
  // Read when asked, after each wait too: she may have opened a log, a timer or an editor meanwhile.
  const putOff = (tapped: boolean) => {
    if (tapped || (restingNow.current && !flushers.size)) return false;
    deferred.current = true;
    return true;
  };
  reconnect.current = async (tapped) => {
    if (putOff(tapped)) return;
    if (reconnecting.current || (clerk as { status?: string }).status === "loading" || (!tapped && !pace.allows())) return;
    deferred.current = false;
    reconnecting.current = true;
    try {
      if (!(await signInReachable(configuration.clerkKey)) || putOff(tapped)) return;
      if (!(await beforeReload(flushers, settlers))) {
        toast("What you’re writing couldn’t be saved, so sign-in wasn’t reopened. It’s still open. Try again in a moment.");
        return;
      }
      if (!live.current || putOff(tapped)) return;
      pace.reloaded();
      retry(true);
    } finally {
      reconnecting.current = false;
    }
  };
  useEffect(() => {
    if (offline && resting && deferred.current) void reconnect.current(false);
  }, [resting, segments.join("/")]);
  useEffect(() => {
    if (!offline) return;
    const app = AppState.addEventListener("change", (status) => { if (status === "active") void reconnect.current(false); });
    let wasOn: boolean | undefined;
    const net = NetInfo.addEventListener((network) => {
      const on = network.isConnected !== false && network.isInternetReachable !== false;
      // Away, it's only noted: coming back to the app tries anyway.
      if (on && wasOn === false && AppState.currentState === "active") void reconnect.current(false);
      wasOn = on;
    });
    return () => { app.remove(); net(); };
  }, [!!offline]);
  if (signIn.kind === "waiting")
    return (
      <Screen brand title="Håfa Baby">
        <Loading />
      </Screen>
    );
  if (signIn.kind === "unreachable")
    return (
      <Screen brand title="Can’t reach sign-in right now">
        <Notice>Håfa Baby couldn’t reach its sign-in service. Nothing on this phone was changed.</Notice>
        <Copy tone="muted">If this keeps happening, close Håfa Baby and open it again.</Copy>
        <Button title="Try again" secondary onPress={() => retry(false)} />
      </Screen>
    );
  // Offline, the saved account stands in for Clerk's until Clerk loads; then Clerk's answer decides, as for any sign-in.
  const isSignedIn = offline ? true : auth.isSignedIn, userId = offline ? offline.userId : auth.userId,
    sessionId = offline ? offline.sessionId : auth.sessionId;
  const stack = (
    // Native push and sheet transitions, as the system draws them.
    <Stack screenOptions={{ headerShown: false, headerBackTitle: "Back", headerBackButtonDisplayMode: "minimal", headerShadowVisible: false, headerTintColor: c.action,
      // Opaque sand (or the warm dark ground) like the tab headers: no system material over the page.
      headerStyle: { backgroundColor: c.background }, headerLargeStyle: { backgroundColor: "transparent" },
      headerTitleStyle: { color: c.text, fontFamily: fonts.semibold }, headerLargeTitleStyle: { color: c.text, fontFamily: fonts.display, fontSize: 36 },
      contentStyle: { backgroundColor: c.background } }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="privacy" />
      <Stack.Screen name="join" />
      <Stack.Screen name="health-information" />
      <Stack.Protected guard={!isSignedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={!!isSignedIn}>
        <Stack.Screen name="(tabs)" options={{ title: "Back" }} />
        <Stack.Screen name="add" options={{ presentation: "modal", headerShown: true, title: "Add" }} />
        {/* One log form over the page, which stays exactly where it was. It slides up to full height in one motion and stays there:
            no half-height stop that jumps up again when the keyboard comes. Close, or a swipe down, takes it away. */}
        <Stack.Screen name="log/[tracker]" options={{ presentation: "formSheet", sheetAllowedDetents: [1], sheetGrabberVisible: true }} />
        {/* Help over either sheet, with its own Close. */}
        <Stack.Screen name="help-sheet" options={{ presentation: "modal", headerShown: true, title: "Help" }} />
        {/* A visit's Numbers, Shots and What they said, the same way over the visit's page. */}
        <Stack.Screen name="visit/[part]" options={{ presentation: "formSheet", sheetAllowedDetents: [1], sheetGrabberVisible: true }} />
        <Stack.Screen name="edit" />
        <Stack.Screen name="record/[id]" />
        <Stack.Screen name="event/[id]" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="profile" />
        <Stack.Screen name="privacy-data" />
        <Stack.Screen name="family" />
        <Stack.Screen name="child" />
        <Stack.Screen name="birth" />
        <Stack.Screen name="birth-record" />
        <Stack.Screen name="birth-day" />
        <Stack.Screen name="what-shows" />
        <Stack.Screen name="reminders" />
        <Stack.Screen name="medicine-check" />
        <Stack.Screen name="sync" />
        <Stack.Screen name="routines" />
        <Stack.Screen name="hospital-bag" />
        <Stack.Screen name="care-history" />
        <Stack.Screen name="care-logs" />
        <Stack.Screen name="stat-details" />
        <Stack.Screen name="care-trends" />
        <Stack.Screen name="daily-patterns" />
        <Stack.Screen name="search" />
        <Stack.Screen name="journal" />
        <Stack.Screen name="day" />
        <Stack.Screen name="help" />
        <Stack.Screen name="people" />
        <Stack.Screen name="paste-visits" />
        <Stack.Screen name="contractions" />
        <Stack.Screen name="doctor-summary" />
        <Stack.Screen name="kicks" />
        <Stack.Screen name="milestones" />
        <Stack.Screen name="well-visits" />
        <Stack.Screen name="growth" />
        <Stack.Screen name="ask-entry" />
        <Stack.Screen name="age" />
        <Stack.Screen name="more" />
        <Stack.Screen name="photos" />
        <Stack.Screen name="photo" />
        <Stack.Screen name="today-photos" />
        <Stack.Screen name="recently-deleted" />
        <Stack.Screen name="unassigned" />
      </Stack.Protected>
    </Stack>
  );
  const signedIn = isSignedIn ? (
    <SignupGate key={sessionId}>
      <BabyProvider key={userId}>
        <AccountGate>
          <ShareCapture />
          <OrganizeRunner />
          <SpaceBoundary><NativeHeaderContext.Provider value={true}>{stack}</NativeHeaderContext.Provider></SpaceBoundary>
          <NotificationResponseHandler />
          <NewsRunner />
          <LaborAlertWatcher />
          <HeldDeletes />
          <BirthSyncRunner />
        </AccountGate>
      </BabyProvider>
    </SignupGate>
  ) : (
    stack
  );
  return (
    <OfflineAccount.Provider value={session}>
      <OfflineFrame offline={!!offline} onRetry={() => void reconnect.current(true)}>{signedIn}</OfflineFrame>
    </OfflineAccount.Provider>
  );
}
/** Navigation paints the same sand / warm-dark ground as the screens, so pushes and sheets never flash white or black. */
function navigationTheme(scheme: string | null | undefined) {
  const base = scheme === "dark" ? DarkTheme : DefaultTheme, c = scheme === "dark" ? palettes.dark : palettes.light;
  return { ...base, colors: { ...base.colors, background: c.background, card: c.background, text: c.text, border: c.tabBarBorder, primary: c.action } };
}
export default function Root() {
  const scheme = useColorScheme(), [fontsLoaded, fontError] = useFonts(fontFiles), ready = fontsLoaded || !!fontError,
    // A new ClerkProvider each attempt, so Clerk itself loads again. The old one is unmounted for a commit first: its
    // cleanup is what lets go of the failed instance, and a provider mounted in the same commit would be handed it back.
    [attempt, setAttempt] = useState({ resume: false, reloading: false }),
    pace = useRef(createReconnectPace()).current;
  useEffect(() => { if (attempt.reloading) setAttempt((now) => ({ ...now, reloading: false })); }, [attempt.reloading]);
  useEffect(() => { if (ready) void SplashScreen.hideAsync().catch(() => undefined); }, [ready]);
  // At launch, and again each time the app is really in front: unfinished and stray voice recordings go; finished ones
  // wait for their own account (lib/dictation-files.ts). iOS also launches the app in the background while the phone is
  // locked; a pass that can't read deletes nothing, so the one when she next opens it does the work.
  useEffect(() => {
    void sweepDictation();
    const app = AppState.addEventListener("change", (status) => { if (status === "active") void sweepDictation(); });
    return () => app.remove();
  }, []);
  const error = checkAuthConfiguration(
    configuration.clerkKey,
    configuration.clerkEnvironment,
    configuration.environment
  );
  // A failed font load falls back to the system face rather than holding the splash.
  if (!ready) return null;
  // Gestures (the album's slide to select) work from the app's root, so on Android a drag that starts one keeps it from
  // the page's scroll view.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ThemeProvider value={navigationTheme(scheme)}>
    <SafeAreaProvider>
      <ToastProvider>
        <StatusBar style="auto" />
        {error ? (
          <Screen title="Håfa Baby">
            <Notice>{error}</Notice>
            <Copy>Install the configured build to open your private space.</Copy>
          </Screen>
        ) : (
          <ShareIntentProvider
            options={{ resetOnBackground: false, scheme: "hafababy", debug: false, disabled: Platform.OS === "web" }}
          >
            {attempt.reloading ? (
              <Screen brand title="Håfa Baby">
                <Loading />
              </Screen>
            ) : <ClerkProvider publishableKey={configuration.clerkKey} tokenCache={clerkTokenCache}>
              <ShareSessionGuard />
              <StockShareBoundary>
                <Routes resume={attempt.resume} pace={pace} retry={(resume) => setAttempt({ resume, reloading: true })} />
              </StockShareBoundary>
            </ClerkProvider>}
          </ShareIntentProvider>
        )}
      </ToastProvider>
    </SafeAreaProvider>
    </ThemeProvider>
    </GestureHandlerRootView>
  );
}
