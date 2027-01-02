import { useState, useCallback } from 'react';
import {
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
  View as RNView,
  Alert,
} from 'react-native';
import { useSSO, useClerk } from '@clerk/expo';
import { useSignUp } from '@clerk/expo/legacy';
import { Stack, useLocalSearchParams, useRouter, Link } from 'expo-router';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';

import { View, Text, Input, Button, useColors } from '@/components/Themed';
import { BrandMark } from '@/components/BrandMark';
import { layout, spacing, fontSize, fontWeight, radius, fontFamily } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { clerkErrorMessage, isCancelledAppleSignIn } from '@/lib/accountAccess';
import { useFailureMessage, useRevealMessage } from '@/hooks/useRevealMessage';
import { beginAccountOnboarding, clearAccountOnboarding, failAccountOnboarding } from '@/lib/accountOnboarding';
import { postSignInRoute } from '@/lib/authProtection';
import { CLERK_ENVIRONMENT, getOrCreateInstallationId, onboardProductionAccount } from '@/lib/clerkMigration';
import { authBackAccessibilityLabel, leaveAuthScreen } from '@/lib/authNavigation';

// Required for OAuth to work properly (for Apple Sign-In)
WebBrowser.maybeCompleteAuthSession();

// NOTE: Native Google Sign-In disabled for now due to crashes
// Using web-based OAuth flow instead for better stability
// TODO: Re-enable native Google Sign-In once the root cause is identified

export default function SignUpScreen() {
  const { signUp, setActive, isLoaded } = useSignUp();
  const { startSSOFlow } = useSSO();
  const clerk = useClerk();
  const router = useRouter();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();

  const [firstName, setFirstName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [pendingVerification, setPendingVerification] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [errorMessage, setErrorMessage, failures] = useFailureMessage();
  // Apple and Google failures show under their own buttons, where the tap happened.
  const [oauthError, setOauthError] = useState<string | null>(null);
  const reveal = useRevealMessage(errorMessage, failures);

  // Clear error when user starts typing
  const clearError = () => { setErrorMessage(null); setOauthError(null); };

  const completeExplicitSignUp = useCallback(async (
    sessionId: string,
    userId: string,
    activate?: (params: { session: string }) => Promise<void>,
  ) => {
    const needsOnboarding = CLERK_ENVIRONMENT === 'production';
    const activateSession = activate ?? setActive;
    if (!activateSession) throw new Error('The new account session is unavailable');

    // Establish the intent and exact owner before activating: AuthProtection may
    // immediately redirect the new session and otherwise mount private queries.
    if (needsOnboarding) await beginAccountOnboarding(sessionId, userId);

    try {
      await activateSession({ session: sessionId });

      if (needsOnboarding) {
        const activeSession = clerk.session;
        if (!activeSession || activeSession.id !== sessionId || activeSession.user.id !== userId) {
          throw new Error('The new account could not be securely verified');
        }
        const token = await activeSession.getToken({
          template: 'recipe-extractor-public-metadata',
        });
        if (!token) throw new Error('The new account session is unavailable');

        const installationId = await getOrCreateInstallationId();
        await onboardProductionAccount(token, installationId);
        await clearAccountOnboarding(sessionId);
      }

      // The production access gate temporarily unmounts navigation; once it
      // verifies this owner, AuthProtection redirects from the auth screen.
      if (!needsOnboarding) router.replace(postSignInRoute(entry));
    } catch (error) {
      if (needsOnboarding) failAccountOnboarding(sessionId, error);
      throw error;
    }
  }, [clerk, entry, router, setActive]);

  // Email/password sign up
  const handleEmailSignUp = async () => {
    if (!isLoaded) return;
    // Starting an email sign-up also drops an Apple or Google failure left under those buttons.
    clearError();

    if (!email.trim() || !password.trim()) {
      setErrorMessage('Please enter your email and password.');
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters.');
      return;
    }

    setIsLoading(true);
    try {
      // Create signup with optional first name
      await signUp.create({
        emailAddress: email.trim(),
        password: password,
        firstName: firstName.trim() || undefined,
      });

      // Send email verification code
      await signUp.prepareEmailAddressVerification({ strategy: 'email_code' });
      setPendingVerification(true);
    } catch (error: any) {
      // Extract user-friendly error message from Clerk
      const clerkError = error.errors?.[0];
      if (clerkError) {
        // Common Clerk error codes and their friendly messages
        switch (clerkError.code) {
          case 'form_identifier_exists':
            setErrorMessage('This email is already registered. Try signing in instead.');
            break;
          case 'form_password_pwned':
            setErrorMessage('This password has been compromised in a data breach. Please choose a different password.');
            break;
          case 'form_password_length_too_short':
            setErrorMessage('Password must be at least 8 characters.');
            break;
          default:
            setErrorMessage(clerkError.longMessage || clerkError.message || 'Could not create account. Please try again.');
        }
      } else {
        setErrorMessage('Could not create account. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Verify email code
  const handleVerifyEmail = async () => {
    if (!isLoaded) return;
    setErrorMessage(null);

    setIsLoading(true);
    try {
      const result = await signUp.attemptEmailAddressVerification({
        code: verificationCode,
      });

      if (result.status === 'complete' && result.createdSessionId && result.createdUserId) {
        await completeExplicitSignUp(result.createdSessionId, result.createdUserId);
      } else {
        setErrorMessage('Could not complete verification. Please try again.');
      }
    } catch (error: any) {
      const clerkError = error.errors?.[0];
      setErrorMessage(clerkError?.longMessage || clerkError?.message || 'Invalid code. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  // Account creation is explicit here; native iOS preserves Apple's relay identity.
  const handleAppleSignUp = useCallback(async () => {
    if (!isLoaded) return;
    clearError();

    setIsLoading(true);
    try {
      if (Platform.OS === 'ios') {
        const credential = await AppleAuthentication.signInAsync({
          requestedScopes: [
            AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
            AppleAuthentication.AppleAuthenticationScope.EMAIL,
          ],
          nonce: Crypto.randomUUID(),
        });
        if (!credential.identityToken) throw new Error('Apple did not provide a sign-up credential');

        const result = await signUp.create({
          strategy: 'oauth_token_apple',
          token: credential.identityToken,
          firstName: credential.fullName?.givenName ?? undefined,
          lastName: credential.fullName?.familyName ?? undefined,
        });
        if (result.status === 'complete' && result.createdSessionId && result.createdUserId) {
          await completeExplicitSignUp(result.createdSessionId, result.createdUserId);
        } else if (result.verifications.externalAccount.status === 'transferable') {
          setOauthError('This Apple account already has a recipe library. Please sign in instead.');
        } else {
          setOauthError('Could not finish creating your Apple account. Please try again.');
        }
      } else {
        const result = await startSSOFlow({
          strategy: 'oauth_apple',
          redirectUrl: Linking.createURL('oauth-callback'),
        });
        if (
          result.createdSessionId && result.signUp?.createdSessionId === result.createdSessionId &&
          result.signUp.createdUserId && result.setActive
        ) {
          await completeExplicitSignUp(result.createdSessionId, result.signUp.createdUserId, result.setActive);
        } else if (result.createdSessionId) {
          setOauthError('This Apple account already has a recipe library. Please sign in instead.');
        }
      }
    } catch (error: unknown) {
      if (!isCancelledAppleSignIn(error)) {
        setOauthError(clerkErrorMessage(error, 'Could not sign up with Apple. Please try again.'));
      }
    } finally {
      setIsLoading(false);
    }
  }, [isLoaded, signUp, startSSOFlow, completeExplicitSignUp]);

  // Google Sign-Up - uses web-based SSO flow on all platforms
  // NOTE: Native Google Sign-In was causing crashes, using web flow for stability
  const handleGoogleSignUp = useCallback(async () => {
    if (!isLoaded) return;
    clearError();

    setIsLoading(true);
    try {
      const result = await startSSOFlow({
        strategy: 'oauth_google',
        redirectUrl: Linking.createURL('oauth-callback'),
      });

      if (
        result.createdSessionId && result.signUp?.createdSessionId === result.createdSessionId &&
        result.signUp.createdUserId && result.setActive
      ) {
        await completeExplicitSignUp(result.createdSessionId, result.signUp.createdUserId, result.setActive);
      } else if (result.createdSessionId) {
        setOauthError('This Google account already has a recipe library. Please sign in instead.');
      }
    } catch (error: unknown) {
      setOauthError(clerkErrorMessage(error, 'Could not sign up with Google. Please try again.'));
    } finally {
      setIsLoading(false);
    }
  }, [isLoaded, startSSOFlow, completeExplicitSignUp]);

  // Verification screen
  if (pendingVerification) {
    return (
      <View collapsable={false} style={styles.container}><Stack.Screen options={{ headerShown: true, headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.actionText,
        title: 'Check your email', headerLeft: () => (<TouchableOpacity
            style={[styles.backButton, { minHeight: 44, marginBottom: 0 }]}
            onPress={() => setPendingVerification(false)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Back to account details"
          >
            <Ionicons name="chevron-back" size={24} color={colors.text} />
            <Text style={[styles.backButtonText, { color: colors.text }]}>Back</Text>
          </TouchableOpacity>) }} />
        <ScrollView {...reveal.scrollProps} contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[
            styles.scrollContent,
            { paddingTop: layout.underHeader, paddingBottom: insets.bottom + spacing.xl + pillRoom }
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Back Button */}


          <RNView style={styles.header}>


            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              We sent a verification code to {email}
            </Text>
          </RNView>

          <RNView style={styles.form}>
            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Verification code</Text>
              <Input
                value={verificationCode}
                onChangeText={(text) => { setVerificationCode(text); clearError(); }}
                placeholder="Enter 6-digit code"
                keyboardType="number-pad"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!isLoading}
                maxLength={6}
              />
            </RNView>

            <Button
              title={isLoading ? 'Verifying...' : 'Verify email'}
              onPress={handleVerifyEmail}
              disabled={isLoading || verificationCode.length < 6}
              loading={isLoading}
              size="lg"
            />
            {/* Below the button, so a failed attempt never pushes it down under a retry tap (UI-07).
                After a failure the keyboard lowers and the page scrolls just enough to show it. */}
            {errorMessage && (
              <RNView ref={reveal.messageRef} accessibilityRole="alert" style={[styles.errorBanner, { backgroundColor: colors.error + '15', borderColor: colors.error }]}>
                <Ionicons name="alert-circle" size={20} color={colors.error} />
                <Text style={[styles.errorText, { color: colors.error }]}>{errorMessage}</Text>
              </RNView>
            )}
          </RNView>
        </ScrollView>
      </View>
    );
  }

  return (
    <View collapsable={false} style={styles.container}><Stack.Screen options={{ headerShown: true, headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.actionText,
        title: 'Create account', headerLeft: () => (<TouchableOpacity
            style={[styles.backButton, { minHeight: 44, marginBottom: 0 }]}
            onPress={() => leaveAuthScreen(router)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={authBackAccessibilityLabel(router)}
          >
            <Ionicons name="chevron-back" size={24} color={colors.text} />
            <Text style={[styles.backButtonText, { color: colors.text }]}>Back</Text>
          </TouchableOpacity>) }} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView {...reveal.scrollProps} contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[
            styles.scrollContent,
            { paddingTop: layout.underHeader, paddingBottom: insets.bottom + spacing.xl + pillRoom }
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Back Button */}


          {/* Logo / Header */}
          <RNView style={styles.header}>


            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              Build a smarter recipe library from videos, websites, photos, and family favorites.
            </Text>
          </RNView>

          {/* OAuth Buttons */}
          <RNView style={styles.oauthContainer}>
            <TouchableOpacity
              accessibilityRole="button"
              style={[styles.oauthButton, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}
              onPress={handleAppleSignUp}
              disabled={isLoading}
              activeOpacity={0.7}
            >
              <Ionicons name="logo-apple" size={20} color={colors.text} />
              <Text style={[styles.oauthButtonText, { color: colors.text }]}>
                Continue with Apple
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              accessibilityRole="button"
              style={[styles.oauthButton, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}
              onPress={handleGoogleSignUp}
              disabled={isLoading}
              activeOpacity={0.7}
            >
              <Ionicons name="logo-google" size={20} color={colors.text} />
              <Text style={[styles.oauthButtonText, { color: colors.text }]}>
                Continue with Google
              </Text>
            </TouchableOpacity>
          </RNView>
          {/* Right under the buttons that were tapped, so it's on screen and they stay put (UI-07). */}
          {oauthError && (
            <RNView testID="oauth-error" style={[styles.errorBanner, styles.oauthError, { backgroundColor: colors.error + '15', borderColor: colors.error }]}
              accessibilityRole="alert">
              <Ionicons name="alert-circle" size={20} color={colors.error} />
              <Text style={[styles.errorText, { color: colors.error }]}>{oauthError}</Text>
            </RNView>
          )}

          {/* Divider */}
          <RNView style={styles.dividerContainer}>
            <RNView style={[styles.dividerLine, { backgroundColor: colors.hairline }]} />
            <Text style={[styles.dividerText, { color: colors.textMuted }]}>or</Text>
            <RNView style={[styles.dividerLine, { backgroundColor: colors.hairline }]} />
          </RNView>

          {/* Email Form */}
          <RNView style={styles.form}>
            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>First name (optional)</Text>
              <Input
                value={firstName}
                onChangeText={(text) => { setFirstName(text); clearError(); }}
                placeholder="Your name"
                autoCapitalize="words"
                autoCorrect={false}
                editable={!isLoading}
              />
            </RNView>

            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Email</Text>
              <Input
                value={email}
                onChangeText={(text) => { setEmail(text); clearError(); }}
                placeholder="you@example.com"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!isLoading}
              />
            </RNView>

            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Password</Text>
              <RNView style={styles.passwordContainer}>
                <Input
                  value={password}
                  onChangeText={(text) => { setPassword(text); clearError(); }}
                  placeholder="At least 8 characters"
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isLoading}
                  style={styles.passwordInput}
                  showClearButton={false}
                />
                <TouchableOpacity
                  accessibilityRole="button" accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                  style={styles.passwordToggle}
                  onPress={() => setShowPassword(!showPassword)}
                >
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    color={colors.textMuted}
                  />
                </TouchableOpacity>
              </RNView>
            </RNView>

            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Confirm password</Text>
              <Input
                value={confirmPassword}
                onChangeText={(text) => { setConfirmPassword(text); clearError(); }}
                placeholder="Type it again"
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!isLoading}
                showClearButton={false}
              />
            </RNView>

            <Button
              title={isLoading ? 'Creating account...' : 'Create account'}
              onPress={handleEmailSignUp}
              disabled={isLoading || !email.trim() || !password.trim() || !confirmPassword.trim()}
              loading={isLoading}
              size="lg"
            />
            {/* Below the button, so a failed attempt never pushes it down under a retry tap (UI-07).
                After a failure the keyboard lowers and the page scrolls just enough to show it. */}
            {errorMessage && (
              <RNView ref={reveal.messageRef} accessibilityRole="alert" style={[styles.errorBanner, { backgroundColor: colors.error + '15', borderColor: colors.error }]}>
                <Ionicons name="alert-circle" size={20} color={colors.error} />
                <Text style={[styles.errorText, { color: colors.error }]}>{errorMessage}</Text>
              </RNView>
            )}
          </RNView>

          {/* Sign In Link */}
          <RNView style={styles.footer}>
            <Text style={[styles.footerText, { color: colors.textSecondary }]}>
              Already have an account?{' '}
            </Text>
            <Link href={{ pathname: '/(auth)/sign-in', params: entry ? { entry } : {} } as any} asChild>
              <TouchableOpacity disabled={isLoading}>
                <Text style={[styles.footerLink, { color: colors.actionText }]}>Sign in</Text>
              </TouchableOpacity>
            </Link>
          </RNView>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingLeft: spacing.xs,
    borderRadius: radius.md,
    marginBottom: spacing.lg,
  },
  backButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    marginLeft: 2,
  },
  header: {
    alignItems: 'flex-start',
    marginBottom: 24,
  },
  logoContainer: {
    width: 80,
    height: 80,
    borderRadius: radius.xl,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  eyebrow: {
    fontSize: fontSize.sm,
    fontFamily: fontFamily.semibold, fontWeight: '600',
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
  },
  title: {
    fontSize: fontSize.xxxl,
    fontFamily: fontFamily.display,
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
  },
  subtitle: {
    fontSize: fontSize.md,
    textAlign: 'left',
  },
  oauthContainer: {
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  oauthButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    minHeight: 50,
    borderWidth: StyleSheet.hairlineWidth,
  },
  oauthButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  dividerContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerText: {
    paddingHorizontal: spacing.md,
    fontSize: fontSize.sm,
  },
  oauthError: { marginBottom: spacing.lg },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  errorText: {
    flex: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  form: {
    gap: spacing.lg,
    marginBottom: spacing.xl,
  },
  inputGroup: {
    gap: spacing.xs,
  },
  label: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  passwordContainer: {
    position: 'relative',
  },
  passwordInput: {
    paddingRight: 48,
  },
  passwordToggle: {
    position: 'absolute',
    right: spacing.md,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  footerText: {
    fontSize: fontSize.md,
  },
  footerLink: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
