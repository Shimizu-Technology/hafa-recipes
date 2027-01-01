import { TextScaleContext } from '@/components/Themed';
import { useTextSize } from '@/hooks/useTextSize';
import { Button, Text, useColors } from '@/components/Themed';
import { offlineRecipes } from '@/lib/offlineRecipes';
import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider } from 'expo-router/react-navigation';
import { QueryClientProvider } from '@tanstack/react-query';
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/expo';
import { useFonts } from 'expo-font';
// One face per weight, imported by path so only these files are bundled.
import { Figtree_400Regular } from '@expo-google-fonts/figtree/400Regular';
import { Figtree_500Medium } from '@expo-google-fonts/figtree/500Medium';
import { Figtree_600SemiBold } from '@expo-google-fonts/figtree/600SemiBold';
import { Figtree_700Bold } from '@expo-google-fonts/figtree/700Bold';
import { Figtree_400Regular_Italic } from '@expo-google-fonts/figtree/400Regular_Italic';
import { Fraunces_500Medium } from '@expo-google-fonts/fraunces/500Medium';
import { Stack } from 'expo-router';
import { liquidGlassHeader } from '@/components/RecipeTabStack';
import { UsageAnalyticsScreenTracker } from '@/components/UsageAnalyticsScreenTracker';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, View, useColorScheme as useSystemColorScheme } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as SecureStore from 'expo-secure-store';
import 'react-native-reanimated';
import { ShareIntentProvider } from 'expo-share-intent';

import { AccountHeaderButton } from '@/components/TabChrome';
import { ImportCloseButton } from '@/components/ImportCloseButton';
import { headerLeftOptions, headerRightOptions } from '@/components/chrome/HeaderButton';
import Colors, { fontFamily } from '@/constants/Colors';
import { useColorScheme } from '@/components/useColorScheme';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { TimerProvider } from '@/contexts/TimerContext';
import { ExtractionProvider } from '@/contexts/ExtractionContext';
import { shouldClearPrivateQueryCache } from '@/lib/authCache';
import { queryClient } from '@/lib/queryClient';
import { tokenCache, CLERK_PUBLISHABLE_KEY, getRecipesApiToken } from '@/lib/auth';
import { api } from '@/lib/api';
import { bindOfflineGroceryIdentity } from '@/lib/offlineStorage';
import { AppLoadingSkeleton } from '@/components/Skeleton';
import { SignInUnreachable } from '@/components/SignInUnreachable';
import { createReconnectPace, signInReachable, signInWaitMs, useSignInState, type ReconnectPace } from '@/lib/signInFallback';
import { OfflineBanner } from '@/components/OfflineBanner';
import { EnvironmentBanner } from '@/components/EnvironmentBanner';
import { CookTimerDoneNotice } from '@/components/CookTimerDoneNotice';
import { FloatingTimerOverlay } from '@/components/FloatingTimerOverlay';
import { ToastHost } from '@/components/Toast';
import { AuthProtection } from '@/components/AuthProtection';
import { ClerkMigrationBridge } from '@/components/ClerkMigrationBridge';
import { AccountAccessGate } from '@/components/AccountAccessGate';
import { GroceryWidgetCoordinator } from '@/components/GroceryWidgetCoordinator';
import { bindGroceryWidgetIdentity } from '@/lib/groceryWidget';
import { initSentry, setSentryUser, addBreadcrumb, captureError, withSentry } from '@/lib/sentry';
import { useHandleShareIntent } from '@/hooks/useShareIntent';

// Initialize Sentry as early as possible
initSentry();

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Ensure that reloading on a stacked route keeps a back button present.
  initialRouteName: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

function RootLayout() {
  // A new ClerkProvider each attempt, so Clerk itself loads again. The old one is unmounted for a commit first: its
  // cleanup is what lets go of the failed instance, and a provider mounted in the same commit would be handed it back.
  const [attempt, setAttempt] = useState({ resume: false, reloading: false });
  const pace = useRef(createReconnectPace()).current;
  useEffect(() => { if (attempt.reloading) setAttempt((now) => ({ ...now, reloading: false })); }, [attempt.reloading]);
  const [loaded, error] = useFonts({
    // Calm: Figtree for the UI, Fraunces 500 for recipe titles only.
    Figtree_400Regular, Figtree_500Medium, Figtree_600SemiBold, Figtree_700Bold, Figtree_400Regular_Italic, Fraunces_500Medium,
  });

  // Expo Router uses Error Boundaries to catch errors in the navigation tree.
  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      // Hide splash screen quickly - we'll show our own skeleton
      SplashScreen.hideAsync();
      addBreadcrumb('navigation', 'App loaded, splash screen hidden');
    }
  }, [loaded]);

  // Show skeleton loading instead of blank/splash screen
  if (!loaded) return <Loading />;

  return (
    <ThemeProvider>
      <ShareIntentProvider options={{ resetOnBackground: false }}>
        {attempt.reloading ? <Loading /> : (
          <ClerkProvider 
            publishableKey={CLERK_PUBLISHABLE_KEY} 
            tokenCache={tokenCache}
          >
            <SignInGate resume={attempt.resume} pace={pace} retry={(resume) => setAttempt({ resume, reloading: true })}>
              <ClerkMigrationBridge>
                <RootLayoutNav />
              </ClerkMigrationBridge>
            </SignInGate>
          </ClerkProvider>
        )}
      </ShareIntentProvider>
    </ThemeProvider>
  );
}

function Loading() {
  // The in-app theme loads after fonts; match the splash, which follows the system appearance.
  const systemScheme = useSystemColorScheme();
  return (
    <View style={{ flex: 1, backgroundColor: Colors[systemScheme === 'dark' ? 'dark' : 'light'].background }}>
      <AppLoadingSkeleton />
    </View>
  );
}

/**
 * Clerk loads once per provider. Until it has, the loading screen; if it hasn't in time (sign-in can't be reached,
 * Dec 10), a plain screen says so, with Try again and what this phone kept, read-only. `retry` makes a new provider;
 * `resume` shows that screen again at once while it loads, for reloads the app starts by itself.
 */
export function SignInGate({ retry, resume, pace, children }: {
  retry: (resume: boolean) => void; resume: boolean; pace: ReconnectPace; children: React.ReactNode;
}) {
  const auth = useAuth(), clerk = useClerk(),
    signIn = useSignInState(auth, SecureStore, CLERK_PUBLISHABLE_KEY, resume ? 0 : signInWaitMs);
  const unreachable = signIn.kind === 'unreachable', live = useRef(false), reconnecting = useRef(false);
  live.current = unreachable && !auth.isLoaded;
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => { if (auth.isLoaded) pace.loaded(); }, [auth.isLoaded]);
  // Coming back to the app, or the network coming back, reloads Clerk once sign-in answers. Each check is paced,
  // answered or not. Not while its load is still trying, nor once it has loaded or this screen has closed meanwhile.
  const reconnect = useRef(async () => {});
  reconnect.current = async () => {
    if (reconnecting.current || (clerk as { status?: string }).status === 'loading' || !pace.allows()) return;
    reconnecting.current = true;
    pace.tried();
    try {
      if (!(await signInReachable(CLERK_PUBLISHABLE_KEY)) || !live.current) return;
      retry(true);
    } finally {
      reconnecting.current = false;
    }
  };
  useEffect(() => {
    if (!unreachable) return;
    const app = AppState.addEventListener('change', (status) => { if (status === 'active') void reconnect.current(); });
    let wasOn: boolean | undefined;
    const net = NetInfo.addEventListener((network) => {
      const on = network.isConnected !== false && network.isInternetReachable !== false;
      if (on && wasOn === false) void reconnect.current();
      wasOn = on;
    });
    return () => { app.remove(); net(); };
  }, [unreachable]);
  if (signIn.kind === 'waiting') return <Loading />;
  if (signIn.kind === 'unreachable') return <SignInUnreachable shelf={signIn.shelf} onRetry={() => retry(false)} />;
  return <>{children}</>;
}

// Wrap with Sentry for error boundary and performance tracking
export default withSentry(RootLayout);

/**
 * Component that syncs auth token with API client.
 * Passes a token getter function so fresh tokens are fetched on each request.
 * Also syncs user context with Sentry for error attribution.
 * 
 * IMPORTANT: Clears the query cache when the user changes to prevent
 * stale data from a previous user showing to a new user.
 */
function AuthTokenSync({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  const { getToken, isSignedIn, isLoaded } = useAuth();
  const { user } = useUser();
  
  // `undefined` means Clerk has not produced the first loaded identity yet.
  const previousUserIdRef = useRef<string | null | undefined>(undefined);
  const identityEpochRef = useRef(0);
  const [boundOfflineIdentity, setBoundOfflineIdentity] = useState<string | null | undefined>(
    undefined,
  );
  const [offlineIdentityBindingFailed, setOfflineIdentityBindingFailed] = useState(false);
  const [offlineIdentityBindingAttempt, setOfflineIdentityBindingAttempt] = useState(0);

  // Commit token lookup and its account authority together before request dispatch.
  useLayoutEffect(() => {
    const owner = isLoaded && isSignedIn ? user?.id ?? null : null;
    api.setAuthContext(owner ? (options) => getRecipesApiToken(getToken, options) : null, owner);
  }, [isSignedIn, isLoaded, getToken, user?.id]);

  useLayoutEffect(() => () => { api.setAuthContext(null, null); }, []);

  // Clear before descendants run effects for every loaded identity boundary:
  // user -> signed out, signed out -> user, and direct account switches.
  useLayoutEffect(() => {
    if (!isLoaded) return;

    const currentUserId = user?.id ?? null;
    const previousUserId = previousUserIdRef.current;

    if (shouldClearPrivateQueryCache(previousUserId, currentUserId)) {
      void queryClient.cancelQueries();
      queryClient.clear();
      addBreadcrumb('auth', 'Query cache cleared due to user change', {
        previousState: previousUserId ? 'signed-in' : 'signed-out',
        nextState: currentUserId ? 'signed-in' : 'signed-out',
      });
    }

    if (previousUserId && previousUserId !== currentUserId) void privateRecipeDrafts.clearAll().catch(captureError);
    previousUserIdRef.current = currentUserId;
  }, [user?.id, isLoaded]);

  // Bind private on-device grocery data before descendants can query it.
  useLayoutEffect(() => {
    if (!isLoaded) return;
    const currentUserId = user?.id ?? null;
    const epoch = ++identityEpochRef.current;
    setOfflineIdentityBindingFailed(false);

    void (async () => {
      try {
        // Binding the same person again, such as from Retry, would erase what was just restored, timers included.
        if (!offlineRecipes.lease(currentUserId)) await offlineRecipes.bindSubject(currentUserId);
        await bindGroceryWidgetIdentity(currentUserId);
        await bindOfflineGroceryIdentity(currentUserId);
      } catch (error) {
        captureError(error instanceof Error ? error : new Error(String(error)), {
          tags: { operation: 'bindOfflineGroceryIdentity' },
        });
        if (identityEpochRef.current !== epoch) return;
        try {
          await bindGroceryWidgetIdentity(currentUserId);
          await bindOfflineGroceryIdentity(currentUserId);
          if (!offlineRecipes.lease(currentUserId)) await offlineRecipes.bindSubject(currentUserId);
        } catch (recoveryError) {
          captureError(
            recoveryError instanceof Error
              ? recoveryError
              : new Error(String(recoveryError)),
            { tags: { operation: 'recoverOfflineGroceryIdentity' } },
          );
          if (identityEpochRef.current === epoch) setOfflineIdentityBindingFailed(true);
          return;
        }
      }
      if (identityEpochRef.current === epoch) setBoundOfflineIdentity(currentUserId);
    })();
  }, [isLoaded, user?.id, offlineIdentityBindingAttempt]);

  // Sync user context with Sentry
  useEffect(() => {
    let isCurrentIdentity = true;
    if (!isLoaded) return () => { isCurrentIdentity = false; };

    if (isSignedIn && user) {
      setSentryUser(null);
      addBreadcrumb('auth', 'User signed in');
      void api.getCurrentUserIdentity()
        .then((identity) => {
          if (isCurrentIdentity) setSentryUser(identity);
        })
        .catch(() => {
          if (!isCurrentIdentity) return;
          setSentryUser(null);
          addBreadcrumb(
            'auth',
            'Durable user identity unavailable for error attribution',
            undefined,
            'warning',
          );
        });
    } else {
      setSentryUser(null);
      addBreadcrumb('auth', 'User signed out or not authenticated');
    }

    return () => { isCurrentIdentity = false; };
  }, [isSignedIn, isLoaded, user?.id]);

  const currentUserId = isLoaded ? user?.id ?? null : undefined;
  if (offlineIdentityBindingFailed) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 16,
          padding: 32,
          backgroundColor: colors.background,
        }}
      >
        <Text style={{ color: colors.text, fontSize: 17, textAlign: 'center' }}>
          We couldn&apos;t prepare private on-device data for this account.
        </Text>
        <Button
          title="Retry"
          onPress={() => setOfflineIdentityBindingAttempt((attempt) => attempt + 1)}
        />
      </View>
    );
  }
  if (boundOfflineIdentity !== currentUserId) return null;

  return <>{children}</>;
}

/**
 * Component that handles incoming share intents.
 * Must be rendered within ShareIntentProvider and after navigation is ready.
 */
function ShareIntentHandler({ children }: { children: React.ReactNode }) {
  useHandleShareIntent();
  return <>{children}</>;
}

function RootLayoutNav() {
  const { scale } = useTextSize();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  // Screens without their own background show the navigation theme's, which is
  // iOS grey by default. Use the Håfa surfaces so every screen sits on cream.
  const navigationTheme = useMemo(() => {
    const base = colorScheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.tint,
        background: colors.background,
        card: colors.backgroundElevated,
        text: colors.text,
        border: colors.border,
      },
    };
  }, [colorScheme, colors]);

  return (
    <TextScaleContext.Provider value={scale}>
    <QueryClientProvider client={queryClient}>
      <NavigationThemeProvider value={navigationTheme}>
        <TimerProvider>
          <AuthTokenSync>
            <AccountAccessGate>
              <GroceryWidgetCoordinator />
              <ExtractionProvider>
                <AuthProtection>
                  <ShareIntentHandler>
                  <UsageAnalyticsScreenTracker />
                  <EnvironmentBanner />
                  {/* Global offline indicator */}
                  <OfflineBanner />
                  {/* Floating timer when leaving cook mode with active timers */}
                  <FloatingTimerOverlay />
                  <CookTimerDoneNotice />
                  <Stack
                    screenOptions={{
                      // Until a screen names itself, the bar would show its file name ("edit-recipe/[id]") as it slides in.
                      title: '',
                      headerStyle: { backgroundColor: colors.headerBand },
                      // The same as the tabs: a large title sits on the page, and the bar colours once it scrolls.
                      headerLargeStyle: { backgroundColor: liquidGlassHeader ? 'transparent' : colors.headerBand },
                      headerLargeTitleShadowVisible: false,
                      headerTintColor: colors.actionText,
                      headerTitleStyle: { fontSize: Math.round(17 * scale), color: colors.text, fontFamily: fontFamily.semibold },
                      headerShadowVisible: false,
                      headerBackTitle: 'Back',
                    }}
                  >
                    <Stack.Screen name="(auth)" options={{ headerShown: false }} />
                    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                    <Stack.Screen name="index" options={{ title: 'Import', headerBackVisible: false,
                      ...headerLeftOptions(() => <ImportCloseButton />),
                      ...headerRightOptions(() => <AccountHeaderButton />) }} />
                    <Stack.Screen name="history" options={{ headerShown: false }} />
                    <Stack.Screen name="search" options={{ title: 'Search' }} />
                    <Stack.Screen name="pantry" options={{ headerTitle: 'My pantry' }} />
                    <Stack.Screen
                      name="settings"
                      options={{ headerTitle: 'Account & settings' }}
                    />
                    <Stack.Screen
                      name="recipe/[id]"
                      options={{
                        // Recipe detail draws its own header over the photo (RecipeDetailChrome).
                        headerShown: false,
                        title: 'Recipe',
                      }}
                    />
                    <Stack.Screen
                      name="add-recipe"
                      options={{
                        headerTitle: 'Write your own',
                        presentation: 'modal',
                        // A clear bar would show the sheet's own white.
                        headerLargeStyle: { backgroundColor: colors.background },
                      }}
                    />
                    <Stack.Screen
                      name="paste-recipe"
                      options={{ headerTitle: 'Paste recipe text' }}
                    />
                  </Stack>
                  {/* Non-blocking confirmations; rendered after the stack so it floats above screens */}
                  <ToastHost />
                  </ShareIntentHandler>
                </AuthProtection>
              </ExtractionProvider>
            </AccountAccessGate>
          </AuthTokenSync>
        </TimerProvider>
      </NavigationThemeProvider>
    </QueryClientProvider>
    </TextScaleContext.Provider>
  );
}
