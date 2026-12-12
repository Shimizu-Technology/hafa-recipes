import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  failAccountOnboarding,
  getAccountOnboardingState,
  hasVerifiedAccountOwner,
  rememberVerifiedAccountOwner,
  restoreAccountOnboarding,
  subscribeToAccountOnboarding,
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

/**
 * One exact owner (`sessionId:userId`) whose count check passed. It's honored for one moment only: the
 * re-check after the bootstrap retire, when /me/identity records the first recipe owner on this phone
 * (`onRetire(previous)` with `previous === null`).
 */
type BootstrapPass = { owner: string; retired: boolean };

/** True only while that bootstrap re-check is running for the same owner and nothing blocks the gate. */
function bootstrapRecheckExempt(pass: BootstrapPass | null, owner: string | null, blocked: boolean): boolean {
  return !!pass && pass.retired && !!owner && pass.owner === owner && !blocked;
}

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
  const [durableSessionId, setDurableSessionId] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [restoredSessionId, setRestoredSessionId] = useState<string | null>(null);
  const [verifiedOwner, setVerifiedOwner] = useState<string | null>(null);
  const [restorationError, setRestorationError] = useState<unknown>(null);
  const [restorationAttempt, setRestorationAttempt] = useState(0);
  const pass = useRef<BootstrapPass | null>(null);
  // The count answer already cached when the current owner arrived; it was earned by someone else.
  const inherited = useRef<{ owner: string | null; answer: number }>({ owner: null, answer: 0 });
  const production = CLERK_ENVIRONMENT === 'production';
  const signedInProduction = production && isLoaded && !!isSignedIn;
  const correctOnboardingOwner = onboarding.status === 'idle' ||
    (onboarding.sessionId === sessionId && onboarding.userId === userId);

  useEffect(() => {
    if (!signedInProduction || !sessionId || !userId) return;
    let active = true;
    setRestorationError(null);
    void restoreAccountOnboarding(sessionId, userId)
      .then(async () => {
        const previouslyVerified = await hasVerifiedAccountOwner(sessionId, userId);
        if (active) {
          setVerifiedOwner(previouslyVerified ? `${sessionId}:${userId}` : null);
          setRestoredSessionId(sessionId);
        }
      })
      .catch((error: unknown) => {
        if (active) setRestorationError(error);
      });
    return () => { active = false; };
  }, [signedInProduction, sessionId, userId, restorationAttempt]);

  // The count key carries the recipe owner scope. /me/identity's first answer on a new install retires that scope
  // and cancels this check mid-flight; following the scope asks again under the new owner instead of waiting for
  // Clerk's next update to re-render the gate (~50 s after a password sign-in, Dec 12).
  useSyncExternalStore(offlineRecipes.subscribe, recipeScope, recipeScope);
  const accountAccess = useQuery({
    queryKey: recipeKeys.count(),
    queryFn: () => api.getRecipeCount(),
    enabled: signedInProduction && !!sessionId && restoredSessionId === sessionId && onboarding.status === 'idle',
    staleTime: 30_000,
  });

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
    !!sessionId && !!userId && verifiedOwner === `${sessionId}:${userId}`,
  );
  const failure = verifiedOfflineOwner ? null : rawFailure;

  // The bootstrap pass. Anything that blocks the gate or changes the owner drops it during this render, so no
  // later render (a retry, a sign-out's cache clear) can reuse it.
  const owner = signedInProduction && sessionId && userId ? `${sessionId}:${userId}` : null;
  const blocked = !owner || onboarding.status !== 'idle' || !correctOnboardingOwner || !!failure;
  if (pass.current && (blocked || pass.current.owner !== owner)) pass.current = null;
  // A pass needs a check answered while this owner was current, not the cached answer an earlier session left.
  if (inherited.current.owner !== owner) inherited.current = { owner, answer: accountAccess.dataUpdatedAt };
  const passedCheck = !!owner && !blocked && restoredSessionId === sessionId && accountAccess.isSuccess &&
    accountAccess.dataUpdatedAt !== inherited.current.answer;
  useLayoutEffect(() => {
    if (passedCheck && owner && pass.current?.owner !== owner) pass.current = { owner, retired: false };
  }, [passedCheck, owner]);
  // Only the first retire from no recipe owner is the bootstrap; a retire from a real owner (a switch or a
  // revocation, as in offlineStorage) or a second retire ends the pass before the gate re-renders.
  useLayoutEffect(() => offlineRecipes.onRetire((previous) => {
    const current = pass.current;
    if (!current) return;
    pass.current = previous === null && !current.retired ? { ...current, retired: true } : null;
  }), []);
  const exempt = bootstrapRecheckExempt(pass.current, owner, blocked);

  useEffect(() => {
    if (
      !signedInProduction || !sessionId || !userId || !accountAccess.isSuccess ||
      !userLoaded || !(durableSessionId === sessionId || hasDurableSignInMethod(user))
    ) return;
    let active = true;
    void rememberVerifiedAccountOwner(sessionId, userId)
      .then(() => {
        if (active) setVerifiedOwner(`${sessionId}:${userId}`);
      })
      .catch((error: unknown) => {
        captureError(error instanceof Error ? error : new Error(String(error)), {
          tags: { operation: 'persistVerifiedAccountOwner' },
        });
      });
    return () => { active = false; };
  }, [signedInProduction, sessionId, userId, accountAccess.isSuccess, userLoaded, user, durableSessionId]);

  const securelySignOut = useCallback(async () => {
    if (!sessionId) throw new Error('The current account session is unavailable');
    // Before any cache or recipe-owner clear can re-key the count check.
    pass.current = null;
    await forgetSignedIn();
    await markMigrationSignedOut(sessionId);
    await clearVerifiedAccountOwner();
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
    if (!user || !sessionId || isLinking || isSecuring) return;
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
      setDurableSessionId(sessionId);
    } catch (error) {
      setLinkError(clerkErrorMessage(error, 'Could not connect this sign-in method. Please try again.'));
    } finally {
      setIsLinking(false);
    }
  }, [isLinking, isSecuring, sessionId, user]);

  const createPassword = useCallback(async () => {
    if (!user || !sessionId || isSecuring || isLinking) return;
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
      setDurableSessionId(sessionId);
    } catch (error) {
      setLinkError(clerkErrorMessage(error, 'Could not save this password. Please try again.'));
    } finally {
      setIsSecuring(false);
    }
  }, [confirmPassword, isLinking, isSecuring, newPassword, sessionId, user]);

  // Guests and development builds retain their existing navigation behavior.
  if (!signedInProduction) return <>{children}</>;

  const loading = onboarding.status === 'pending' ||
    (restoredSessionId !== sessionId && !restorationError) ||
    (accountAccess.isPending && !exempt) || !userLoaded;
  const needsConnection = !loading && !failure && !verifiedOfflineOwner &&
    durableSessionId !== sessionId && !hasDurableSignInMethod(user);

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
