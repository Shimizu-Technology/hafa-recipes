import { TextInput } from '@/components/Themed';
import { useState, useCallback, useRef } from 'react';
import type { TextInput as TextInputHandle } from 'react-native';
import {
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
  Image,
  View as RNView,
  Alert,
} from 'react-native';
import { useSignIn } from '@clerk/expo/legacy';
import { Stack, useRouter, useLocalSearchParams, Link } from 'expo-router';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';

import { View, Text, Input, Button, useColors } from '@/components/Themed';
import { BrandMark } from '@/components/BrandMark';
import { layout, spacing, fontSize, fontWeight, radius, fontFamily } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { clerkErrorMessage, isCancelledAppleSignIn, shouldNavigateAfterSessionActivation } from '@/lib/accountAccess';
import { postSignInRoute } from '@/lib/authProtection';
import { CLERK_ENVIRONMENT } from '@/lib/clerkMigration';
import {
  MOBILE_OAUTH_CALLBACK_URL,
  signInWithAppleToken,
  signInWithBrowserProvider,
} from '@/lib/socialAuthentication';
import { authBackAccessibilityLabel, leaveAuthScreen } from '@/lib/authNavigation';
import { useFailureMessage, useRevealMessage } from '@/hooks/useRevealMessage';
import { supportedCodeFactors, secondFactorLabel, type CodeFactor } from '@/lib/signInVerification';

// Required for OAuth to work properly (for Apple Sign-In)
WebBrowser.maybeCompleteAuthSession();

// NOTE: Native Google Sign-In disabled for now due to crashes
// Using web-based OAuth flow instead for better stability
// TODO: Re-enable native Google Sign-In once the root cause is identified

export default function SignInScreen() {
  const { signIn, setActive, isLoaded } = useSignIn();
  const router = useRouter();
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage, failures] = useFailureMessage();
  // Apple and Google failures show under their own buttons, where the tap happened.
  const [oauthError, setOauthError] = useState<string | null>(null);
  const reveal = useRevealMessage(errorMessage, failures);

  const [verification, setVerification] = useState<{
    factors: CodeFactor[];
    selected: CodeFactor;
    prepared: boolean;
  } | null>(null);
  const [verificationCode, setVerificationCode] = useState('');
  const busyRef = useRef(false);
  const passwordRef = useRef<TextInputHandle>(null);

  const prepareVerification = async (factor: CodeFactor, factors: CodeFactor[]) => {
    if (!signIn) return;
    setVerification({ factors, selected: factor, prepared: false });
    setVerificationCode('');
    if (factor.strategy === 'email_code') {
      await signIn.prepareSecondFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId });
    } else if (factor.strategy === 'phone_code') {
      await signIn.prepareSecondFactor({ strategy: 'phone_code', phoneNumberId: factor.phoneNumberId });
    }
    setVerification({ factors, selected: factor, prepared: true });
  };

  const handleVerificationMethod = async (factor: CodeFactor) => {
    if (!verification || busyRef.current) return;
    busyRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      await prepareVerification(factor, verification.factors);
    } catch (error) {
      setErrorMessage(clerkErrorMessage(error, 'Could not send the code. Please try again.'));
    } finally {
      busyRef.current = false;
      setIsLoading(false);
    }
  };

  const handleVerify = async () => {
    if (!signIn || !setActive || !verification?.prepared || !verificationCode.trim() || busyRef.current) return;
    busyRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const result = await signIn.attemptSecondFactor({
        strategy: verification.selected.strategy,
        code: verificationCode.trim(),
      });
      if (result.status === 'complete' && result.createdSessionId) {
        await setActive({ session: result.createdSessionId });
        if (shouldNavigateAfterSessionActivation(CLERK_ENVIRONMENT)) router.replace(postSignInRoute(entry));
      } else {
        setErrorMessage('Verification is not complete. Please try again.');
      }
    } catch (error) {
      setErrorMessage(clerkErrorMessage(error, 'Could not verify the code. Please try again.'));
    } finally {
      busyRef.current = false;
      setIsLoading(false);
    }
  };

  const leaveVerification = () => {
    if (busyRef.current) return;
    setVerification(null);
    setVerificationCode('');
    setErrorMessage(null);
  };

  // Clear error when user starts typing
  const clearError = () => { setErrorMessage(null); setOauthError(null); };

  // Email/password sign in
  const handleEmailSignIn = async () => {
    if (!isLoaded || busyRef.current) return;
    clearError();

    if (!email.trim() || !password.trim()) {
      setErrorMessage('Please enter your email and password.');
      return;
    }

    busyRef.current = true;
    setIsLoading(true);
    try {
      const result = await signIn.create({
        identifier: email.trim(),
        password: password,
      });

      if (result.status === 'complete') {
        await setActive({ session: result.createdSessionId });
        if (shouldNavigateAfterSessionActivation(CLERK_ENVIRONMENT)) router.replace(postSignInRoute(entry));
      } else if (['needs_second_factor', 'needs_client_trust'].includes(result.status ?? '')) {
        const factors = supportedCodeFactors(result.supportedSecondFactors);
        if (factors.length) {
          setPassword('');
          try {
            await prepareVerification(factors[0], factors);
          } catch (error) {
            setErrorMessage(clerkErrorMessage(error, 'Could not send the code. Please try again.'));
          }
        } else {
          setErrorMessage('This sign-in needs a verification method that is not available here. Try another sign-in method or restore your library below.');
        }
      } else {
        setErrorMessage('Could not complete sign in. Please try again.');
      }
    } catch (error: any) {
      // Extract user-friendly error message from Clerk (don't console.error - it's noisy)
      const clerkError = error.errors?.[0];
      if (clerkError) {
        switch (clerkError.code) {
          case 'form_identifier_not_found':
          case 'form_password_incorrect':
          case 'strategy_for_user_invalid':
            setErrorMessage('That email and password did not match. Try again, use Apple or Google, or restore your library below.');
            break;
          default:
            setErrorMessage(clerkError.longMessage || clerkError.message || 'Invalid email or password.');
        }
      } else {
        setErrorMessage('Could not sign in. Please check your connection and try again.');
      }
    } finally {
      busyRef.current = false;
      setIsLoading(false);
    }
  };

  // iOS uses Apple's native credential. Neither path is allowed to create an account.
  const handleAppleSignIn = useCallback(async () => {
    if (!isLoaded) return;
    clearError();

    setIsLoading(true);
    try {
      const result = Platform.OS === 'ios'
        ? await (async () => {
          const credential = await AppleAuthentication.signInAsync({
            requestedScopes: [
              AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
              AppleAuthentication.AppleAuthenticationScope.EMAIL,
            ],
            nonce: Crypto.randomUUID(),
          });
          return signInWithAppleToken(signIn, credential.identityToken ?? '');
        })()
        : await signInWithBrowserProvider(signIn, 'oauth_apple', MOBILE_OAUTH_CALLBACK_URL);

      if (result.status === 'complete') {
        await setActive({ session: result.sessionId });
        if (shouldNavigateAfterSessionActivation(CLERK_ENVIRONMENT)) router.replace(postSignInRoute(entry));
      } else if (result.status === 'account_not_found') {
        setOauthError('This Apple account is not connected to an existing library. Restore your library by email below, then connect Apple from inside Håfa.');
      } else if (result.status === 'incomplete') {
        setOauthError('Could not finish signing in with Apple. Please try again.');
      }
    } catch (error: unknown) {
      if (!isCancelledAppleSignIn(error)) {
        setOauthError(clerkErrorMessage(error, 'Could not sign in with Apple. Please try again.'));
      }
    } finally {
      setIsLoading(false);
    }
  }, [entry, isLoaded, signIn, setActive, router]);

  // Google Sign-In - uses web-based SSO flow on all platforms
  // NOTE: Native Google Sign-In was causing crashes, using web flow for stability
  const handleGoogleSignIn = useCallback(async () => {
    if (!isLoaded) return;
    clearError();

    setIsLoading(true);
    try {
      const result = await signInWithBrowserProvider(
        signIn,
        'oauth_google',
        MOBILE_OAUTH_CALLBACK_URL,
      );

      if (result.status === 'complete') {
        await setActive({ session: result.sessionId });
        if (shouldNavigateAfterSessionActivation(CLERK_ENVIRONMENT)) router.replace(postSignInRoute(entry));
      } else if (result.status === 'account_not_found') {
        setOauthError('This Google account is not connected to an existing library. Restore your library by email below, then connect Google from inside Håfa.');
      } else if (result.status === 'incomplete') {
        setOauthError('Could not finish signing in with Google. Please try again.');
      }
    } catch (error: unknown) {
      setOauthError(clerkErrorMessage(error, 'Could not sign in with Google. Please try again.'));
    } finally {
      setIsLoading(false);
    }
  }, [entry, isLoaded, signIn, setActive, router]);

  return (
    <View collapsable={false} style={styles.container}><Stack.Screen options={{ headerShown: true, headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background }, headerTintColor: colors.actionText,
        title: verification ? 'Check your email' : 'Welcome back', headerLeft: () => (<TouchableOpacity
            style={[styles.backButton, { minHeight: 44, marginBottom: 0 }]}
            onPress={() => verification ? leaveVerification() : leaveAuthScreen(router)}
            disabled={isLoading}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={verification ? 'Back to sign in' : authBackAccessibilityLabel(router)}
          >
            <Ionicons name="chevron-back" size={24} color={colors.text} />
            <Text style={[styles.backButtonText, { color: colors.text }]}>Back</Text>
          </TouchableOpacity>) }} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        {/* Each step starts at its own top, not where the last one was scrolled to. */}
        <ScrollView key={verification ? 'code' : 'sign-in'} {...reveal.scrollProps} contentInsetAdjustmentBehavior="automatic"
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
              {verification ? 'One more check to keep your recipe library secure.' : 'Sign in to save, plan, shop, and cook from your recipe library.'}
            </Text>
          </RNView>

          {!verification && <>
          {/* OAuth Buttons */}
          <RNView style={styles.oauthContainer}>
            <TouchableOpacity
              style={[styles.oauthButton, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}
              onPress={handleAppleSignIn}
              disabled={isLoading}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Continue with Apple"
            >
              <Ionicons name="logo-apple" size={20} color={colors.text} />
              <Text style={[styles.oauthButtonText, { color: colors.text }]}>
                Continue with Apple
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.oauthButton, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}
              onPress={handleGoogleSignIn}
              disabled={isLoading}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Continue with Google"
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

          </>}

          {verification ? (
            <RNView style={styles.form}>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {verification.selected.strategy === 'email_code'
                  ? `${verification.prepared ? 'Enter the code sent to' : 'Send a code to'} ${verification.selected.safeIdentifier}.`
                  : verification.selected.strategy === 'phone_code'
                    ? `${verification.prepared ? 'Enter the code sent to' : 'Send a code to'} ${verification.selected.safeIdentifier}.`
                    : verification.selected.strategy === 'totp'
                      ? 'Enter the code from your authenticator app.'
                      : 'Enter one of your unused backup codes.'}
              </Text>
              <TextInput
                style={{ backgroundColor: colors.backgroundElevated, borderRadius: radius.md,
                  padding: spacing.md, fontSize: fontSize.md, color: colors.text,
                  fontFamily: fontFamily.regular, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}
                placeholderTextColor={colors.textMuted}
                accessibilityLabel="Verification code"
                value={verificationCode}
                onChangeText={(text) => { setVerificationCode(text); clearError(); }}
                placeholder={verification.selected.strategy === 'backup_code' ? 'Backup code' : 'Verification code'}
                keyboardType={verification.selected.strategy === 'backup_code' ? 'default' : 'number-pad'}
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                editable={!isLoading && verification.prepared}
              />
              <Button
                title="Verify and sign in"
                onPress={handleVerify}
                disabled={isLoading || !verification.prepared || !verificationCode.trim()}
                loading={isLoading}
                size="lg"
              />
              {(verification.selected.strategy === 'email_code' || verification.selected.strategy === 'phone_code') && (
                <Button
                  title={verification.prepared ? 'Send a new code' : 'Send code'}
                  onPress={() => handleVerificationMethod(verification.selected)}
                  disabled={isLoading}
                  variant="outline"
                />
              )}
              {verification.factors.filter((factor) => factor !== verification.selected).map((factor, index) => (
                <Button
                  key={`${factor.strategy}-${index}`}
                  title={secondFactorLabel(factor)}
                  onPress={() => handleVerificationMethod(factor)}
                  disabled={isLoading}
                  variant="outline"
                />
              ))}
              {/* After every code action, so a failed Verify or Send never moves a button (UI-07). */}
              {errorMessage && (
                <RNView ref={reveal.messageRef}
                  style={[styles.errorBanner, { backgroundColor: colors.error + '15', borderColor: colors.error }]}
                  accessibilityRole="alert"
                >
                  <Ionicons name="alert-circle" size={20} color={colors.error} />
                  <Text style={[styles.errorText, { color: colors.error }]}>{errorMessage}</Text>
                </RNView>
              )}
            </RNView>
          ) : <>
          {/* Email Form */}
          <RNView style={styles.form}>
            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Email</Text>
              <Input
                value={email}
                onChangeText={(text) => { setEmail(text); clearError(); }}
                placeholder="you@example.com"
                accessibilityLabel="Email"
                textContentType="emailAddress"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!isLoading}
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
              />
            </RNView>

            <RNView style={styles.inputGroup}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>Password</Text>
              <RNView style={styles.passwordContainer}>
                <Input
                  value={password}
                  onChangeText={(text) => { setPassword(text); clearError(); }}
                  inputRef={passwordRef}
                  placeholder="Your password"
                  accessibilityLabel="Password"
                  textContentType="password"
                  returnKeyType="go"
                  onSubmitEditing={() => { void handleEmailSignIn(); }}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isLoading}
                  style={styles.passwordInput}
                  showClearButton={false}
                />
                <TouchableOpacity
                  style={styles.passwordToggle}
                  onPress={() => setShowPassword(!showPassword)}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                >
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    color={colors.textMuted}
                  />
                </TouchableOpacity>
              </RNView>
            </RNView>

            <Button
              title={isLoading ? 'Signing in...' : 'Sign in'}
              onPress={handleEmailSignIn}
              disabled={isLoading || !email.trim() || !password.trim()}
              loading={isLoading}
              size="lg"
            />
            {/* Below the button, so a failed attempt never pushes it down under a retry tap (UI-07).
                After a failure the keyboard lowers and the page scrolls just enough to show it. */}
            {errorMessage && (
              <RNView ref={reveal.messageRef}
                style={[styles.errorBanner, { backgroundColor: colors.error + '15', borderColor: colors.error }]}
                accessibilityRole="alert"
              >
                <Ionicons name="alert-circle" size={20} color={colors.error} />
                <Text style={[styles.errorText, { color: colors.error }]}>{errorMessage}</Text>
              </RNView>
            )}

            <Link href={{ pathname: '/(auth)/recover-account', params: entry ? { entry } : {} } as any} asChild>
              <TouchableOpacity
                style={StyleSheet.flatten([
                  styles.recoveryButton,
                  {
                    backgroundColor: colors.backgroundElevated,
                    borderColor: colors.border,
                  },
                ])}
                disabled={isLoading}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel="Restore my library"
              >
                <Ionicons name="library-outline" size={19} color={colors.actionText} />
                <RNView style={styles.recoveryCopy}>
                  <Text style={[styles.recoveryTitle, { color: colors.text }]}>
                    Restore my library
                  </Text>
                  <Text style={[styles.recoverySubtitle, { color: colors.textSecondary }]}>
                    Forgot your password or changed sign-in methods?
                  </Text>
                </RNView>
                <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
              </TouchableOpacity>
            </Link>
          </RNView>

          {/* Sign Up Link */}
          <RNView style={styles.footer}>
            <Text style={[styles.footerText, { color: colors.textSecondary }]}>
              Don't have an account?{' '}
            </Text>
            <Link href={{ pathname: '/(auth)/sign-up', params: entry ? { entry } : {} } as any} asChild>
              <TouchableOpacity disabled={isLoading}>
                <Text style={[styles.footerLink, { color: colors.actionText }]}>Sign up</Text>
              </TouchableOpacity>
            </Link>
          </RNView>
          </>}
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
    alignItems: 'center',
    position: 'absolute',
    right: spacing.xs,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 44,
  },
  recoveryButton: {
    alignItems: 'center',
    borderRadius: radius.lg,
    borderWidth: 0,
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.md,
  },
  recoveryCopy: { flex: 1, gap: 2 },
  recoveryTitle: { fontFamily: fontFamily.semibold, fontWeight: '600', fontSize: fontSize.sm },
  recoverySubtitle: { fontFamily: fontFamily.regular, fontSize: fontSize.xs },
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
