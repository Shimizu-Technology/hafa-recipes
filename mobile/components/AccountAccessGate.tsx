import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TouchableOpacity, View as RNView } from 'react-native';
import { useAuth, useClerk, useUser } from '@clerk/expo';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as WebBrowser from 'expo-web-browser';

import { BrandMark } from '@/components/BrandMark';
import { Button, Input, Text, View, useColors } from '@/components/Themed';
import { fontFamily, fontSize, radius, spacing } from '@/constants/Colors';
import { recipeKeys } from '@/hooks/useRecipes';
import {
  canUseVerifiedAccountOffline,
  classifyAccountAccessError,
  clerkErrorMessage,
  hasDurableSignInMethod,
} from '@/lib/accountAccess';
import {
  beginAccountOnboarding,
  clearAccountOnboarding,
  clearVerifiedAccountOwner,
  endVerifiedAccountSession,
  failAccountOnboarding,
  getAccountOnboardingState,
  getVerifiedAccountOwner,
  hasVerifiedAccountOwner,
  rememberVerifiedAccountOwner,
  restoreAccountOnboarding,
  subscribeToAccountOnboarding,
  subscribeToVerifiedAccountOwner,
} from '@/lib/accountOnboarding';
import { api } from '@/lib/api';
import {
  CLERK_ENVIRONMENT,
  getOrCreateInstallationId,
  markMigrationSignedOut,
  onboardProductionAccount,
} from '@/lib/clerkMigration';
import { forgetSignedIn } from '@/lib/signInFallback';
import { clearGroceryWidgetSession } from '@/lib/groceryWidget';
import { clearAllOfflineGroceryData } from '@/lib/offlineStorage';
import { offlineRecipes } from '@/lib/offlineRecipes';
import { recipeScope } from '@/lib/recipeQueryScope';
import { captureError } from '@/lib/sentry';
import { inspectOAuthCallback, MOBILE_OAUTH_CALLBACK_URL } from '@/lib/socialAuthentication';

/** Keep production private screens and widgets behind one verified owner boundary. */
export function AccountAccessGate({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { isLoaded, isSignedIn, sessionId, userId, getToken } = useAuth();
  const { user, isLoaded: userLoaded } = useUser();
  const { signOut } = useClerk();
  const onboarding = useSyncExternalStore(
    subscribeToAccountOnboarding,
    getAccountOnboardingState,
    getAccountOnboardingState,
  );
  const [isLinking, setIsLinking] = useState(false);
  const [isSecuring, setIsSecuring] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [durableOwner, setDurableOwner] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [restoredOwner, setRestoredOwner] = useState<string | null>(null);
  // Read from the one store that sign-out and refusals revoke synchronously, never a copy that could go stale.
  const verifiedOwner = useSyncExternalStore(
    subscribeToVerifiedAccountOwner,
    getVerifiedAccountOwner,
    getVerifiedAccountOwner,
  );
  const [restorationError, setRestorationError] = useState<unknown>(null);
  const [restorationAttempt, setRestorationAttempt] = useState(0);
  const production = CLERK_ENVIRONMENT === 'production';
  const signedInProduction = production && isLoaded && !!isSignedIn;
  // The exact Clerk owner this gate checks; null until both IDs exist, and then nothing opens.
  const owner = signedInProduction && sessionId && userId ? `${sessionId}:${userId}` : null;
  const correctOnboardingOwner = onboarding.status === 'idle' ||
    (onboarding.sessionId === sessionId && onboarding.userId === userId);

  useEffect(() => {
    if (!signedInProduction || !sessionId || !userId) return;
    let active = true;
    setRestorationError(null);
    void restoreAccountOnboarding(sessionId, userId)
      .then(async () => {
        await hasVerifiedAccountOwner(sessionId, userId);
        if (active) setRestoredOwner(`${sessionId}:${userId}`);
      })
      .catch((error: unknown) => {
        if (active) setRestorationError(error);
      });
    return () => { active = false; };
  }, [signedInProduction, sessionId, userId, restorationAttempt]);

  // The count key carries the recipe owner scope. /me/identity's first answer on a new install retires that scope
  // and cancels this check mid-flight; following the scope asks again under the new owner instead of waiting for
  // Clerk's next update to re-render the gate (~50 s after a password sign-in, Dec 12). The gate stays closed
  // while it asks: no answer from another scope, session or user opens it.
  useSyncExternalStore(offlineRecipes.subscribe, recipeScope, recipeScope);
  const accountAccess = useQuery({
    queryKey: [...recipeKeys.count(), owner],
    queryFn: () => api.getRecipeCount(),
    enabled: !!owner && restoredOwner === owner && onboarding.status === 'idle',
    staleTime: 30_000,
  });

  // An identity or recovery refusal ends offline access on this phone, in memory and in the keychain, so an offline
  // Try again or relaunch can't fall back to it. Plain network errors keep it.
  const refusal = accountAccess.isError
    ? classifyAccountAccessError(accountAccess.error).kind
    : onboarding.status === 'failed' ? classifyAccountAccessError(onboarding.error).kind : null;
  const refused = refusal === 'identity' || refusal === 'recovery';
  useLayoutEffect(() => {
    if (!refused) return;
    void clearVerifiedAccountOwner().catch((error: unknown) => {
      captureError(error instanceof Error ? error : new Error(String(error)), {
        tags: { operation: 'revokeVerifiedAccountOwner' },
      });
    });
  }, [refused]);

  // A boolean, not the Clerk user object, so a new user reference alone never re-runs the remember.
  const durableMethod = userLoaded && (durableOwner === owner || hasDurableSignInMethod(user));
  useEffect(() => {
    if (!owner || !sessionId || !userId || !accountAccess.isSuccess || !durableMethod) return;
    void rememberVerifiedAccountOwner(sessionId, userId).catch((error: unknown) => {
      captureError(error instanceof Error ? error : new Error(String(error)), {
        tags: { operation: 'persistVerifiedAccountOwner' },
      });
    });
  }, [owner, sessionId, userId, accountAccess.isSuccess, durableMethod]);

  const securelySignOut = useCallback(async () => {
    if (!sessionId) throw new Error('The current account session is unavailable');
    // Offline access ends first and for good, before any step below can clear caches and re-check this account.
    await endVerifiedAccountSession(sessionId);
    await forgetSignedIn();
    await markMigrationSignedOut(sessionId);
    await clearGroceryWidgetSession(true).catch((error: unknown) => {
      captureError(error instanceof Error ? error : new Error(String(error)), {
        tags: { operation: 'clearGroceryWidgetOnAccountRecoverySignOut' },
      });
    });
    api.setTokenGetter(null);
    await queryClient.cancelQueries();
    queryClient.clear();
    await clearAllOfflineGroceryData();
            await privateRecipeDrafts.clearAll();
    await clearAccountOnboarding();
    await signOut();
  }, [queryClient, sessionId, signOut]);

  const handleSignOut = useCallback(() => {
    Alert.alert(
      'Sign out of this account?',
      'Your recipes stay safe, but you will need the original connected sign-in method to return.',
      [
        { text: 'Stay Signed In', style: 'cancel' },
        {
          text: 'Sign Out Anyway',
          style: 'destructive',
          onPress: () => {
            void securelySignOut().catch((error: unknown) => {
              Alert.alert('Could Not Sign Out', clerkErrorMessage(error, 'Please try again.'));
            });
          },
        },
      ],
    );
  }, [securelySignOut]);

  const retryOnboarding = useCallback(async () => {
    if (onboarding.status !== 'failed' || !sessionId || !userId) return;
    if (onboarding.sessionId !== sessionId || onboarding.userId !== userId) return;

    try {
      await beginAccountOnboarding(sessionId, userId);
      const token = await getToken({ template: 'recipe-extractor-public-metadata' });
      if (!token) throw new Error('The account session is unavailable');
      await onboardProductionAccount(token, await getOrCreateInstallationId());
      await clearAccountOnboarding(sessionId);
    } catch (error) {
      failAccountOnboarding(sessionId, error);
    }
  }, [getToken, onboarding, sessionId, userId]);

  const connectProvider = useCallback(async (strategy: 'oauth_apple' | 'oauth_google') => {
    if (!user || !owner || isLinking || isSecuring) return;
    setLinkError(null);
    setIsLinking(true);

    try {
      const redirectUrl = MOBILE_OAUTH_CALLBACK_URL;
      const provider = strategy.replace(/^oauth_/, '');
      const pendingAccount = user.externalAccounts.find((account) =>
        account.provider.replace(/^oauth_/, '') === provider &&
        account.verification?.status !== 'verified',
      );
      const externalAccount = pendingAccount
        ? await pendingAccount.reauthorize({ redirectUrl })
        : await user.createExternalAccount({ strategy, redirectUrl });
      const verificationUrl = externalAccount.verification?.externalVerificationRedirectURL;
      if (!verificationUrl) throw new Error('The provider did not return a secure connection link');

      const browserResult = await WebBrowser.openAuthSessionAsync(
        verificationUrl.toString(),
        redirectUrl,
      );
      if (browserResult.type !== 'success') return;

      const callback = inspectOAuthCallback(browserResult.url, redirectUrl);
      if (callback.status === 'cancelled') return;
      if (callback.status === 'provider_error') {
        throw new Error('The provider could not finish connecting. Please try again.');
      }
      const refreshed = await user.reload({ rotatingTokenNonce: callback.nonce });
      if (!hasDurableSignInMethod(refreshed)) {
        throw new Error('Your sign-in method was not verified. Please try again.');
      }
      setDurableOwner(owner);
    } catch (error) {
      setLinkError(clerkErrorMessage(error, 'Could not connect this sign-in method. Please try again.'));
    } finally {
      setIsLinking(false);
    }
  }, [isLinking, isSecuring, owner, user]);

  const createPassword = useCallback(async () => {
    if (!user || !owner || isSecuring || isLinking) return;
    setLinkError(null);
    if (newPassword.length < 8) {
      setLinkError('Create a password with at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLinkError('The passwords do not match.');
      return;
    }

    setIsSecuring(true);
    try {
      const updated = await user.updatePassword({
        newPassword,
        signOutOfOtherSessions: false,
      });
      if (!updated.passwordEnabled) {
        throw new Error('The password could not be verified. Please try again.');
      }
      setNewPassword('');
      setConfirmPassword('');
      setDurableOwner(owner);
    } catch (error) {
      setLinkError(clerkErrorMessage(error, 'Could not save this password. Please try again.'));
    } finally {
      setIsSecuring(false);
    }
  }, [confirmPassword, isLinking, isSecuring, newPassword, owner, user]);

  // Guests and development builds retain their existing navigation behavior.
  if (!signedInProduction) return <>{children}</>;

  const rawFailure = restorationError
    ? classifyAccountAccessError(restorationError)
    : onboarding.status === 'failed'
    ? classifyAccountAccessError(onboarding.error)
    : accountAccess.isError
      ? classifyAccountAccessError(accountAccess.error)
      : null;
  // A previously verified exact session keeps its offline grocery access. Identity
  // rejections are never bypassed, even if this device was verified before.
  const verifiedOfflineOwner = !restorationError && canUseVerifiedAccountOffline(
    rawFailure,
    !!owner && verifiedOwner === owner,
  );
  const failure = verifiedOfflineOwner ? null : rawFailure;

  const loading = !owner || onboarding.status === 'pending' ||
    (restoredOwner !== owner && !restorationError) ||
    accountAccess.isPending || !userLoaded;
  const needsConnection = !loading && !failure && !verifiedOfflineOwner &&
    (!owner || durableOwner !== owner) && !hasDurableSignInMethod(user);

  if (!correctOnboardingOwner || failure || needsConnection || loading) {
    const recovery = !correctOnboardingOwner || failure?.kind === 'recovery' || failure?.kind === 'identity';

    return (
      <View style={styles.container}>
        <RNView style={[styles.card, { backgroundColor: colors.card, borderColor: colors.cardBorder }]}>
          <BrandMark size={70} style={{ backgroundColor: colors.backgroundSecondary }} />
          {loading && correctOnboardingOwner && !failure ? (
            <>
              <ActivityIndicator color={colors.actionText} size="large" style={styles.loader} />
              <Text style={styles.title}>Preparing your recipe library</Text>
              <Text style={[styles.description, { color: colors.textSecondary }]}>
                We&apos;re checking your account before opening your private recipes.
              </Text>
            </>
          ) : needsConnection && correctOnboardingOwner ? (
            <>
              <Text style={styles.eyebrow}>One quick security step</Text>
              <Text style={styles.title}>Keep your recipes within reach</Text>
              <Text style={[styles.description, { color: colors.textSecondary }]}>
                Your recipe library is safe. Create a password so you can always return, even if Apple or Google changes.
              </Text>
              {linkError && (
                <Text style={[styles.error, { color: colors.error }]} accessibilityRole="alert">
                  {linkError}
                </Text>
              )}
              <RNView style={styles.inputGroup}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>New password</Text>
                <RNView style={styles.passwordContainer}>
                  <Input
                    value={newPassword}
                    onChangeText={(value) => { setNewPassword(value); setLinkError(null); }}
                    placeholder="At least 8 characters"
                    secureTextEntry={!showPasswords}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!isSecuring && !isLinking}
                    showClearButton={false}
                    style={styles.passwordInput}
                  />
                  <TouchableOpacity
                    style={styles.passwordToggle}
                    onPress={() => setShowPasswords((visible) => !visible)}
                    disabled={isSecuring || isLinking}
                    accessibilityRole="button"
                    accessibilityLabel={showPasswords ? 'Hide passwords' : 'Show passwords'}
                  >
                    <Ionicons
                      name={showPasswords ? 'eye-off-outline' : 'eye-outline'}
                      size={20}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                </RNView>
              </RNView>
              <RNView style={styles.inputGroup}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>Confirm password</Text>
                <Input
                  value={confirmPassword}
                  onChangeText={(value) => { setConfirmPassword(value); setLinkError(null); }}
                  placeholder="Enter it again"
                  secureTextEntry={!showPasswords}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isSecuring && !isLinking}
                  showClearButton={false}
                  onSubmitEditing={() => { void createPassword(); }}
                  returnKeyType="done"
                />
              </RNView>
              <Button
                title={isSecuring ? 'Saving password…' : 'Save password and open my recipes'}
                onPress={() => void createPassword()}
                disabled={
                  isLinking || isSecuring || newPassword.length < 8 || confirmPassword.length < 8
                }
                loading={isSecuring}
              />
              <RNView style={styles.providerDivider}>
                <RNView style={[styles.dividerLine, { backgroundColor: colors.border }]} />
                <Text style={[styles.dividerText, { color: colors.textSecondary }]}>or connect a provider</Text>
                <RNView style={[styles.dividerLine, { backgroundColor: colors.border }]} />
              </RNView>
              <RNView style={styles.providerButtons}>
                <Button
                  title="Connect Apple"
                  onPress={() => void connectProvider('oauth_apple')}
                  disabled={isSecuring || isLinking}
                  loading={isLinking}
                  variant="outline"
                />
                <Button
                  title="Connect Google"
                  onPress={() => void connectProvider('oauth_google')}
                  disabled={isSecuring || isLinking}
                  variant="outline"
                />
              </RNView>
              <TouchableOpacity
                onPress={handleSignOut}
                style={styles.secondaryAction}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.textSecondary }}>Use a different account</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <RNView style={[styles.icon, { backgroundColor: `${colors.tint}18` }]}>
                <Ionicons name={recovery ? 'shield-checkmark-outline' : 'cloud-offline-outline'} size={30} color={colors.actionText} />
              </RNView>
              <Text style={styles.title}>
                {recovery ? 'Your recipe library needs reconnecting' : 'We couldn’t reach your recipes'}
              </Text>
              <Text style={[styles.description, { color: colors.textSecondary }]}>
                {recovery
                  ? 'Your recipes are safe. This sign-in is not connected to the original account. Use your original sign-in method or contact support.'
                  : 'Your account is still here. Check your connection and try again.'}
              </Text>
              {correctOnboardingOwner && (
                <Button
                  title="Try Again"
                  onPress={() => {
                    if (restorationError) setRestorationAttempt((attempt) => attempt + 1);
                    else if (onboarding.status === 'failed') void retryOnboarding();
                    else void accountAccess.refetch();
                  }}
                />
              )}
              <Button title="Sign Out" variant="outline" onPress={handleSignOut} />
            </>
          )}
        </RNView>
      </View>
    );
  }

  return <>{children}</>;
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.lg },
  card: {
    alignItems: 'stretch',
    gap: spacing.md,
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
  },
  loader: { alignSelf: 'flex-start', marginTop: spacing.sm },
  eyebrow: { fontFamily: fontFamily.bold, fontWeight: '700', fontSize: fontSize.sm },
  title: { fontFamily: fontFamily.display, fontSize: fontSize.xxl, lineHeight: 37 },
  description: { fontSize: fontSize.md, lineHeight: 23 },
  error: { fontSize: fontSize.sm, lineHeight: 19 },
  inputGroup: { gap: spacing.xs },
  label: { fontFamily: fontFamily.medium, fontWeight: '500', fontSize: fontSize.sm },
  passwordContainer: { position: 'relative' },
  passwordInput: { paddingRight: 52 },
  passwordToggle: {
    alignItems: 'center',
    bottom: 0,
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 44,
    position: 'absolute',
    right: spacing.xs,
    top: 0,
  },
  providerDivider: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { fontFamily: fontFamily.medium, fontWeight: '500', fontSize: fontSize.xs },
  providerButtons: { gap: spacing.sm },
  icon: { alignItems: 'center', alignSelf: 'flex-start', borderRadius: radius.full, height: 52, justifyContent: 'center', width: 52 },
  secondaryAction: { alignItems: 'center', paddingVertical: spacing.sm },
});
