import { ClerkProvider, useAuth } from "@clerk/expo";
import { Stack, ThemeProvider, DarkTheme, DefaultTheme } from "expo-router";
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState, type PropsWithChildren } from "react";
import { Platform, View, useColorScheme } from "react-native";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { ShareIntentProvider } from "expo-share-intent";
import { configuration, checkAuthConfiguration } from "@/lib/config";
import { clerkTokenCache } from "@/lib/clerk-token-cache";
import { BabyProvider } from "@/lib/context";
import { secret } from "@/lib/device-secret";
import { OfflineAccount, offlineBanner, useSignInState } from "@/lib/offline-account";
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
import { Button, Copy, Loading, Notice, Screen, ToastProvider, NativeHeaderContext, fonts, palettes, useColors } from "@/components/ui";
import { fontFiles } from "@/lib/fonts";

// The sand splash stays up until Newsreader and DM Sans are ready, so the first frame is already in Soft.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
/**
 * Offline mode's banner, above every page while sign-in can't be reached. The same tree either way, so when Clerk loads
 * for the same account nothing reopens: the page she's on stays, and the banner goes. Below it the top inset is spent.
 */
function OfflineFrame({ offline, children }: PropsWithChildren<{ offline: boolean }>) {
  const c = useColors(), insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1 }}>
      {offline && (
        <View style={{ paddingTop: insets.top + 6, paddingBottom: 10, paddingHorizontal: 16, backgroundColor: c.tile, borderBottomWidth: 1, borderBottomColor: c.border }}>
          <Copy kind="small" tone="muted">{offlineBanner}</Copy>
        </View>
      )}
      <SafeAreaInsetsContext.Provider value={offline ? { ...insets, top: 0 } : insets}>{children}</SafeAreaInsetsContext.Provider>
    </View>
  );
}
export function Routes({ retry }: { retry: () => void }) {
  const auth = useAuth(),
    { state: signIn, end } = useSignInState(auth, secret, `${configuration.clerkEnvironment}:${configuration.clerkKey}`),
    c = useColors();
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
        <Button title="Try again" secondary onPress={retry} />
      </Screen>
    );
  const offline = signIn.kind === "offline" ? signIn.account : null;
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
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="sync" />
        <Stack.Screen name="routines" />
        <Stack.Screen name="hospital-bag" />
        <Stack.Screen name="care-history" />
        <Stack.Screen name="care-logs" />
        <Stack.Screen name="search" />
        <Stack.Screen name="journal" />
        <Stack.Screen name="day" />
        <Stack.Screen name="help" />
        <Stack.Screen name="contractions" />
        <Stack.Screen name="doctor-summary" />
        <Stack.Screen name="kicks" />
        <Stack.Screen name="milestones" />
        <Stack.Screen name="well-visits" />
        <Stack.Screen name="growth" />
        <Stack.Screen name="ask-entry" />
        <Stack.Screen name="more" />
        <Stack.Screen name="photos" />
        <Stack.Screen name="photo" />
        <Stack.Screen name="today-photos" />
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
    <OfflineAccount.Provider value={offline ? { account: offline, end } : null}>
      <OfflineFrame offline={!!offline}>{signedIn}</OfflineFrame>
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
    // Try again looks afresh: the saved account, and Clerk, after another wait.
    [attempt, setAttempt] = useState(0);
  useEffect(() => { if (ready) void SplashScreen.hideAsync().catch(() => undefined); }, [ready]);
  const error = checkAuthConfiguration(
    configuration.clerkKey,
    configuration.clerkEnvironment,
    configuration.environment
  );
  // A failed font load falls back to the system face rather than holding the splash.
  if (!ready) return null;
  return (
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
            <ClerkProvider publishableKey={configuration.clerkKey} tokenCache={clerkTokenCache}>
              <ShareSessionGuard />
              <StockShareBoundary><Routes key={attempt} retry={() => setAttempt((n) => n + 1)} /></StockShareBoundary>
            </ClerkProvider>
          </ShareIntentProvider>
        )}
      </ToastProvider>
    </SafeAreaProvider>
    </ThemeProvider>
  );
}
