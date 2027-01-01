import { TextInput } from '@/components/Themed';
import { fontFamily } from '@/constants/Colors';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { recipeScope, assertRecipeScope } from '@/lib/recipeQueryScope';
import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import React, { useEffect, useState } from 'react';
import { StyleSheet, Pressable, TouchableOpacity, Linking, Alert, View as RNView, ScrollView, Share, Switch, ActivityIndicator, Modal, useWindowDimensions } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUser, useClerk, useAuth } from '@clerk/expo';
import { Stack, useRouter } from 'expo-router';
import Ionicons from '@/components/Icon';
import Constants from 'expo-constants';

import { View, Text, Card, Divider, useColors, TextScaleContext } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { BrandMark } from '@/components/BrandMark';
import { SettingsProfileCard } from '@/components/SettingsProfileCard';
import { useCurrentUserIdentity, useRecipeCount, useSavedRecipes } from '@/hooks/useRecipes';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { useImportPreferences } from '@/hooks/useImportPreferences';
import { useRecipeDefaults } from '@/hooks/useRecipeDefaults';
import type { DefaultVisibility } from '@/lib/recipeDefaults';
import { API_BASE_URL, SHOW_DEVELOPER_TOOLS } from '@/lib/api';
import { captureMessage, captureError } from '@/lib/sentry';
import { useTheme, ThemePreference } from '@/contexts/ThemeContext';
import { clearAllOfflineGroceryData } from '@/lib/offlineStorage';
import { forgetSignedIn } from '@/lib/signInFallback';
import { clearAccountChatStorage } from '@/lib/chatDrafts';
import { CLERK_ENVIRONMENT, markMigrationSignedOut } from '@/lib/clerkMigration';
import { clearGroceryWidgetSession, eraseDeletedAccountGroceryWidget } from '@/lib/groceryWidget';
import { hasDurableSignInMethod } from '@/lib/accountAccess';
import { clearAccountOnboarding, clearVerifiedAccountOwner, endVerifiedAccountSession } from '@/lib/accountOnboarding';
import { useTimerSoundPreference, TIMER_SOUNDS, TimerSoundOption, playTimerSoundPreview } from '@/hooks/useTimerSound';
import { useTTSVoice, TTS_VOICES, TTSVoice } from '@/hooks/useTTS';
import { useTextSize, TEXT_SIZE_LABELS, TextSizeOption } from '@/hooks/useTextSize';
import { layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { resolveAppVersion } from '@/lib/appVersion';
import { resolveSettingsProfileName } from '@/lib/settingsProfile';
import { formatLibraryRecipeCount } from '@/lib/recipeCount';
import { loadUsageAnalyticsPreference, setUsageAnalyticsPreference } from '@/lib/usageAnalytics';

const APP_STORE_URL = 'https://apps.apple.com/us/app/recipe-extractor-gu/id6755892896';
const WEBSITE_URL = 'https://hafa-recipes.com';
const PRIVACY_URL = 'https://hafa-recipes.com/privacy';
const SUPPORT_URL = 'https://hafa-recipes.com/support';
const DEVELOPER_URL = 'https://shimizu-technology.com';
const APP_VERSION = resolveAppVersion(Constants.expoConfig?.version);

/** New recipes start as Public or Private. Saved on the account, so every phone and the web share it. */
function NewRecipeVisibilityRow({ colors, sheet, stackChoices }: { colors: ReturnType<typeof useColors>; sheet: { backgroundColor: string; borderColor: string }; stackChoices: boolean }) {
  const { isSignedIn } = useAuth();
  const identity = useCurrentUserIdentity(Boolean(isSignedIn));
  const ownerId = isSignedIn ? identity.data?.id ?? null : null;
  const preferences = useImportPreferences(ownerId);
  const { save, isSaving } = useRecipeDefaults(ownerId);
  const current: DefaultVisibility = preferences.isPublic ? 'public' : 'private';
  const choose = (visibility: DefaultVisibility) => {
    if (!ownerId || !preferences.ready || isSaving) return;
    void save({ visibility }).catch(() => Alert.alert('Couldn’t save this setting', 'Please check your connection and try again.'));
  };
  const options = [{ key: 'public', label: 'Public' }, { key: 'private', label: 'Private' }] as const;
  return (
    <RNView style={[styles.compactCard, sheet, { marginTop: spacing.sm }]}>
      <RNView style={styles.compactRow}>
        <Text style={[styles.compactLabel, { color: colors.text }]}>New recipes start as</Text>
        <RNView accessibilityRole="radiogroup" style={[styles.segmentedControl, stackChoices && styles.segmentedControlStacked, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
          {options.map((option, index) => (
            <Pressable
              key={option.key}
              onPress={() => choose(option.key)}
              disabled={!ownerId || !preferences.ready || isSaving}
              accessibilityRole="radio"
              accessibilityLabel={`New recipes start as ${option.label}`}
              accessibilityState={{ checked: current === option.key, disabled: !ownerId || !preferences.ready || isSaving }}
              style={[
                styles.segmentedOption,
                stackChoices && styles.segmentedOptionStacked,
                current === option.key && { backgroundColor: colors.chromeSegment },
                !stackChoices && index === 0 && styles.segmentedFirst,
                !stackChoices && index === options.length - 1 && styles.segmentedLast,
              ]}
            >
              <Text style={[styles.segmentedText, { color: current === option.key ? colors.onChromeSegment : colors.textSecondary }]}>{option.label}</Text>
            </Pressable>
          ))}
        </RNView>
        <Text style={{ fontSize: fontSize.sm, color: colors.textMuted }}>
          {current === 'public'
            ? 'Anyone can find your new recipes in Discover. You can still make any recipe private.'
            : 'Only you can open your new recipes. You can still make any recipe public.'}
        </Text>
      </RNView>
    </RNView>
  );
}

function SectionHeader({ title }: { title: string }) {
  const colors = useColors();
  return <Text accessibilityRole="header" style={{ fontSize: 15, lineHeight: 20, fontWeight: '600', color: colors.text, marginLeft: 4, marginBottom: 8 }}>{title}</Text>;
}

interface MenuItemProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value?: string;
  onPress?: () => void;
  colors: ReturnType<typeof useColors>;
}

function MenuItem({ icon, label, value, onPress, colors }: MenuItemProps) {
  const content = (
    <RNView
      style={styles.menuItem}
    >
      <RNView style={styles.menuItemLeft}>
        <RNView style={[styles.menuIconCircle, { backgroundColor: colors.surface2 }]}>
          <Ionicons name={icon} size={18} color={colors.text} />
        </RNView>
        <Text style={[styles.menuLabel, { color: colors.text }]}>{label}</Text>
      </RNView>
      {value ? (
        <Text style={[styles.menuValue, { color: colors.textMuted }]} numberOfLines={1}>
          {value}
        </Text>
      ) : onPress ? (
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      ) : null}
    </RNView>
  );

  if (onPress) {
    return (
      <TouchableOpacity onPress={onPress} activeOpacity={0.7} accessibilityRole="button">
        {content}
      </TouchableOpacity>
    );
  }

  return content;
}

/** Account and app preferences, presented from the root stack rather than as a tab. */
export default function SettingsScreen() {
  const creationScope = recipeScope();
  const queryClient = useQueryClient();
  const router = useRouter();
  const colors = useColors();
  const groupSheet = { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline };
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const { isSignedIn, isLoaded, sessionId } = useAuth();
  const { user } = useUser();
  const ownCount = useRecipeCount(undefined, !!isSignedIn);
  const savedRecipes = useSavedRecipes(!!isSignedIn);
  const isCountError = (ownCount.isError && !ownCount.data) || (savedRecipes.isError && !savedRecipes.data);
  const refetchCount = () => { void ownCount.refetch(); void savedRecipes.refetch(); };
  const { signOut } = useClerk();
  const [isDeleting, setIsDeleting] = useState(false);
  const { api } = require('@/lib/api');
  const { themePreference, setThemePreference } = useTheme();
  const { soundPreference, setTimerSound } = useTimerSoundPreference();
  const { voice: ttsVoice, setVoice: setTTSVoice } = useTTSVoice();
  const { textSize, setTextSize, scale } = useTextSize();
  const textScale = useWindowDimensions().fontScale * scale;
  const stackChoices = textScale >= 1.3;
  const stackAbout = textScale >= 2;
  const [shareAnalytics, setShareAnalytics] = useState<boolean | null>(null);
  const [savingAnalytics, setSavingAnalytics] = useState(false);
  useEffect(() => {
    void loadUsageAnalyticsPreference().then(setShareAnalytics);
  }, []);

  const toggleUsageAnalytics = async (next: boolean) => {
    setSavingAnalytics(true);
    try {
      await setUsageAnalyticsPreference(next);
      setShareAnalytics(next);
    } catch {
      setShareAnalytics(false);
      Alert.alert('Couldn’t save analytics setting', 'Please try again.');
    } finally {
      setSavingAnalytics(false);
    }
  };

  // UI state for compact pickers
  const [showTimerSoundPicker, setShowTimerSoundPicker] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showDeveloper, setShowDeveloper] = useState(false);

  // Profile editing state
  const [showProfileModal, setShowProfileModal] = useState(false);
  const keyboardHeight = useKeyboardHeight(showProfileModal);
  const [firstName, setFirstName] = useState(user?.firstName || '');
  const [lastName, setLastName] = useState(user?.lastName || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const handleClearCache = () => {
    Alert.alert(
      'Clear Cache',
      'This will refresh all recipe data from the server.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => {
            queryClient.clear();
            Alert.alert('Done', 'Cache cleared successfully');
          },
        },
      ]
    );
  };

  const handleSignOut = () => {
    const unsecuredAccount = CLERK_ENVIRONMENT === 'production' && !hasDurableSignInMethod(user);
    Alert.alert(
      unsecuredAccount ? 'Sign-in Method Not Connected' : 'Sign Out',
      unsecuredAccount
        ? 'This account has no connected Apple, Google, or password sign-in. Signing out may prevent you from finding your recipes again.'
        : 'Are you sure you want to sign out?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: unsecuredAccount ? 'Sign Out Anyway' : 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            // A deliberate sign-out opts this installation out of silent Clerk
            // migration so a future production build cannot sign it back in.
            try {
              if (!sessionId) throw new Error('Clerk session is unavailable');
              // Offline access ends first and for good, before any step below can clear caches and re-check this account.
              await endVerifiedAccountSession(sessionId);
              await forgetSignedIn();
              await markMigrationSignedOut(sessionId);
              await clearAccountOnboarding();
            } catch {
              Alert.alert(
                'Couldn’t sign out',
                'Håfa Recipes could not securely clear this device session. Please try again.',
              );
              return;
            }

            await clearGroceryWidgetSession(true).catch((error) =>
              captureError(error instanceof Error ? error : new Error(String(error)), {
                tags: { operation: 'clearGroceryWidgetOnSignOut' },
              }),
            );

            // IMPORTANT: Remove token getter FIRST to prevent new authenticated requests
            api.setTokenGetter(null);

            // Cancel all in-flight queries to prevent 401 errors
            await queryClient.cancelQueries();

            // Clear all cached data to prevent stale data for next user
            queryClient.clear();
            await clearAllOfflineGroceryData();
            await privateRecipeDrafts.clearAll();

            // Now sign out from Clerk
            await signOut();
          },
        },
      ]
    );
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account',
      'This permanently deletes your Håfa account: your recipes, grocery lists, meal plans and saved data. One Håfa account works across Håfa apps, so anything you saved in another Håfa app with this account (such as Håfa Workouts or Håfa Baby) is deleted too. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Account',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Final Confirmation',
              'This is permanent. Your data in every Håfa app will be deleted forever.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete Forever',
                  style: 'destructive',
                  onPress: async () => {
                    setIsDeleting(true);
                    let accountDeleted = false;
                    let chatCleanupFailed = false;
                    let deviceCleanupFailed = false;
                    try {
                      let appUserId = JSON.parse(creationScope)[1] ?? undefined;
                      if (!appUserId) {
                        try {
                          appUserId = (await api.getCurrentUserIdentity()).id;
                        } catch (error) {
                          captureError(error instanceof Error ? error : new Error(String(error)), {
                            tags: { operation: 'identifyChatOnAccountDelete' },
                          });
                        }
                      }
                      if (!appUserId) throw new Error("Cannot delete account before its stable owner is verified");
                      assertRecipeScope(creationScope);
                      await api.deleteAccount();
                      accountDeleted = true;
                      // The account is gone: every erase below runs even if one before it fails, and a failure is
                      // reported. The saved-account pointer goes first, so a half-done erase is never shown offline.
                      const erase = async (operation: string, step: () => Promise<unknown>) => {
                        try {
                          await step();
                        } catch (error) {
                          deviceCleanupFailed = true;
                          captureError(error instanceof Error ? error : new Error(String(error)), { tags: { operation } });
                        }
                      };
                      await erase('forgetSignedInOnAccountDelete', forgetSignedIn);
                      await erase('clearPantryOnAccountDelete', async () =>
                        (await import('@/lib/pantryWrites')).clearPendingPantry(appUserId));
                      try {
                        await clearAccountChatStorage(appUserId);
                      } catch (error) {
                        chatCleanupFailed = true;
                        captureError(error instanceof Error ? error : new Error(String(error)), {
                          tags: { operation: 'clearChatOnAccountDelete' },
                        });
                      }
                      if (sessionId) {
                        await markMigrationSignedOut(sessionId).catch(() => undefined);
                      }
                      await erase('clearVerifiedOwnerOnAccountDelete', () =>
                        sessionId ? endVerifiedAccountSession(sessionId) : clearVerifiedAccountOwner());
                      await erase('clearOnboardingOnAccountDelete', clearAccountOnboarding);
                      // Discarding marks the owner deleted on the device, so the later sign-out never archives its
                      // pending widget edits.
                      await erase('clearGroceryWidgetOnAccountDelete', () => eraseDeletedAccountGroceryWidget(appUserId));

                      // Remove token getter FIRST
                      api.setTokenGetter(null);

                      // Cancel all in-flight queries
                      await erase('cancelQueriesOnAccountDelete', () => queryClient.cancelQueries());

                      // Clear all cached data
                      queryClient.clear();
                      // Offline recipe copies and the grocery list, then private drafts.
                      await erase('clearOfflineDataOnAccountDelete', () => clearAllOfflineGroceryData(appUserId));
                      await erase('clearDraftsOnAccountDelete', () => privateRecipeDrafts.clearAll());

                      await signOut();
                      if (chatCleanupFailed || deviceCleanupFailed) {
                        Alert.alert(
                          'Account Deleted',
                          deviceCleanupFailed
                            ? 'Some data saved on this device could not be removed. Uninstall Håfa Recipes to clear it.'
                            : 'Chat history saved on this device could not be removed. Uninstall Håfa Recipes to clear it.',
                        );
                      }
                    } catch (error: any) {
                      if (accountDeleted) {
                        Alert.alert(
                          'Account Deleted',
                          deviceCleanupFailed
                            ? 'Your account was deleted, but this device could not finish signing out or remove its saved data. Uninstall Håfa Recipes to clear the local data.'
                            : chatCleanupFailed
                            ? 'Your account was deleted, but this device could not finish signing out or remove saved chat history. Uninstall Håfa Recipes to clear the local data.'
                            : 'Your account was deleted, but this device could not finish signing out. Close and reopen Håfa Recipes, or reinstall it if the session remains.',
                        );
                      } else {
                        Alert.alert('Couldn’t delete your account', 'Please try again.');
                      }
                    } finally {
                      setIsDeleting(false);
                    }
                  },
                },
              ]
            );
          },
        },
      ]
    );
  };

  const handleOpenAPI = () => {
    Linking.openURL(`${API_BASE_URL}/docs`);
  };

  const handleShareApp = async () => {
    try {
      await Share.share({
        message: `Check out Håfa Recipes!\n\nTransform cooking videos from TikTok, YouTube, and Instagram into detailed recipes using AI.\n\nDownload it here: ${APP_STORE_URL}`,
      });
    } catch {
      // Share cancelled by user - not an error
    }
  };

  const handleSaveProfile = async () => {
    if (!user) return;

    setIsSavingProfile(true);
    try {
      await user.update({
        firstName: firstName.trim() || undefined,
        lastName: lastName.trim() || undefined,
      });
      setShowProfileModal(false);
      Alert.alert('Success', 'Your profile has been updated! Your name will appear on recipes you share.');
    } catch (error: any) {
      Alert.alert('Couldn’t update your profile', 'Please try again.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleOpenProfileModal = () => {
    // Reset to current values when opening
    setFirstName(user?.firstName || '');
    setLastName(user?.lastName || '');
    setShowProfileModal(true);
  };

  const profileName = resolveSettingsProfileName(isSignedIn, user);

  return (
    <TextScaleContext.Provider value={scale}>
    <View style={[styles.container, { backgroundColor: colors.groupedBackground }]}><Stack.Screen options={{ headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, title: 'Settings', headerTitle: 'Settings' }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.xl + pillRoom }]}
      >
        {/* User Profile Card */}
        <RNView style={styles.section}>
          <SectionHeader title="Account" />
          <SettingsProfileCard
            isLoaded={isLoaded}
            isSignedIn={Boolean(isSignedIn)}
            profileName={profileName}
            user={user}
            onPress={isSignedIn ? handleOpenProfileModal : () => router.push('/(auth)/sign-in')}
          />
          {isSignedIn && (
            isCountError ? (
              <TouchableOpacity
                style={styles.recipeCountRow}
                onPress={refetchCount}
                accessibilityRole="button"
                accessibilityLabel="Try loading your recipe count again"
              >
                <Text style={[styles.recipeCountText, { color: colors.textSecondary }]}>
                  Couldn’t load your recipe count.{' '}
                  <Text style={[styles.recipeCountText, { color: colors.actionText }]}>Try again</Text>
                </Text>
              </TouchableOpacity>
            ) : (
              <RNView style={styles.recipeCountRow}>
                <Text style={[styles.recipeCountText, { color: colors.textSecondary }]}>
                  {ownCount.data && savedRecipes.data ? formatLibraryRecipeCount(ownCount.data.count, savedRecipes.total) : 'Counting your recipes…'}
                </Text>
              </RNView>
            )
          )}
        </RNView>

        {/* Data Section */}
        <RNView style={styles.section}>
          <SectionHeader title="Data" />
          <RNView style={[styles.menuGroup, groupSheet]}>
            <MenuItem
              icon="trash-outline"
              label="Clear Cache"
              onPress={handleClearCache}
              colors={colors}
            />
          </RNView>
        </RNView>

        <RNView style={styles.section}>
          <SectionHeader title="Safety" />
          <RNView style={[styles.menuGroup, groupSheet]}>
            <MenuItem
              icon="shield-checkmark-outline"
              label="Safety Center"
              onPress={() => router.push('/safety' as any)}
              colors={colors}
            />
          </RNView>
        </RNView>

        {isSignedIn && (
          <RNView style={styles.section}>
            <SectionHeader title="Sharing" />
            <RNView style={[styles.menuGroup, groupSheet]}>
              <MenuItem
                icon="link-outline"
                label="Sharing links"
                onPress={() => router.push('/sharing-links')}
                colors={colors}
              />
            </RNView>
            <NewRecipeVisibilityRow colors={colors} sheet={groupSheet} stackChoices={stackChoices} />
          </RNView>
        )}

        {/* Appearance Section - Combined Theme + Text Size */}
        <RNView style={styles.section}>
          <SectionHeader title="Appearance" />
          <RNView style={[styles.compactCard, groupSheet]}>
            {/* Theme Row */}
            <RNView style={styles.compactRow}>
              <Text style={[styles.compactLabel, { color: colors.text }]}>Theme</Text>
              <RNView style={[styles.segmentedControl, stackChoices && styles.segmentedControlStacked, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
                {([
                  { key: 'system', label: 'Auto' },
                  { key: 'light', label: 'Light' },
                  { key: 'dark', label: 'Dark' },
                ] as const).map((theme, index) => (
                  <Pressable
                    key={theme.key}
                    onPress={() => setThemePreference(theme.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`${theme.label === 'Auto' ? 'Automatic' : theme.label} theme`}
                    accessibilityState={{ selected: themePreference === theme.key }}
                    style={[
                      styles.segmentedOption,
                      stackChoices && styles.segmentedOptionStacked,
                      themePreference === theme.key && { backgroundColor: colors.chromeSegment },
                      !stackChoices && index === 0 && styles.segmentedFirst,
                      !stackChoices && index === 2 && styles.segmentedLast,
                    ]}
                  >
                    <Text style={[
                      styles.segmentedText,
                      { color: themePreference === theme.key ? colors.onChromeSegment : colors.textSecondary },
                    ]}>
                      {theme.label}
                    </Text>
                  </Pressable>
                ))}
              </RNView>
            </RNView>

            <RNView style={[styles.compactDivider, { backgroundColor: colors.hairline }]} />

            {/* Text Size Row */}
            <RNView style={styles.compactRow}>
              <Text style={[styles.compactLabel, { color: colors.text }]}>Text Size</Text>
              <RNView style={[styles.segmentedControl, stackAbout && styles.segmentedControlStacked, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
                {([
                  { key: 'small', label: 'S' },
                  { key: 'medium', label: 'M' },
                  { key: 'large', label: 'L' },
                  { key: 'extra-large', label: 'XL' },
                ] as const).map((size, index) => (
                  <Pressable
                    key={size.key}
                    onPress={() => setTextSize(size.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Text size ${size.key.replace('-', ' ')}`}
                    accessibilityState={{ selected: textSize === size.key }}
                    style={[
                      styles.segmentedOption,
                      stackAbout && styles.segmentedOptionStacked,
                      textSize === size.key && { backgroundColor: colors.chromeSegment },
                      !stackAbout && index === 0 && styles.segmentedFirst,
                      !stackAbout && index === 3 && styles.segmentedLast,
                    ]}
                  >
                    <Text style={[
                      styles.segmentedText,
                      { color: textSize === size.key ? colors.onChromeSegment : colors.textSecondary },
                    ]}>
                      {size.label}
                    </Text>
                  </Pressable>
                ))}
              </RNView>
            </RNView>
          </RNView>
        </RNView>

        {/* Sound & Voice Section - Compact Pickers */}
        <RNView style={styles.section}>
          <SectionHeader title="Sound & voice" />
          <RNView style={[styles.compactCard, groupSheet]}>
            {/* Timer Sound Picker */}
            <TouchableOpacity
              style={styles.pickerRow}
              onPress={() => setShowTimerSoundPicker(true)}
              activeOpacity={0.7}
              accessibilityRole="button"
            >
              <RNView style={styles.pickerLeft}>
                <Ionicons name="notifications-outline" size={20} color={colors.actionText} style={styles.pickerIcon} />
                <RNView style={styles.pickerText}>
                  <Text style={[styles.pickerLabel, { color: colors.text }]}>Timer sound</Text>
                  <Text style={[styles.pickerValue, { color: colors.textMuted }]}>
                    {TIMER_SOUNDS.find(s => s.id === soundPreference)?.label || 'Default'}
                  </Text>
                </RNView>
              </RNView>
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </TouchableOpacity>

            <RNView style={[styles.compactDivider, { backgroundColor: colors.hairline }]} />

            {/* AI Voice Picker */}
            <TouchableOpacity
              style={styles.pickerRow}
              onPress={() => setShowVoicePicker(true)}
              activeOpacity={0.7}
              accessibilityRole="button"
            >
              <RNView style={styles.pickerLeft}>
                <Ionicons name="mic-outline" size={20} color={colors.actionText} style={styles.pickerIcon} />
                <RNView style={styles.pickerText}>
                  <Text style={[styles.pickerLabel, { color: colors.text }]}>AI voice</Text>
                  <Text style={[styles.pickerValue, { color: colors.textMuted }]}>
                    {TTS_VOICES.find(v => v.id === ttsVoice)?.name || 'Alloy'}
                  </Text>
                </RNView>
              </RNView>
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          </RNView>
        </RNView>

        {/* Timer Sound Picker Modal */}
        <Modal
          visible={showTimerSoundPicker}
          transparent
          animationType="fade"
          onRequestClose={() => setShowTimerSoundPicker(false)}
        >
          <RNView style={styles.modalOverlay}>
            <TapOutside onPress={() => setShowTimerSoundPicker(false)} />
            <RNView style={[styles.pickerModal, { backgroundColor: colors.card }]}>
              <RNView style={styles.pickerModalHeader}>
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.pickerModalTitle, { color: colors.text }]}>Timer sound</Text>
                <TouchableOpacity
                  onPress={() => setShowTimerSoundPicker(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Close Timer Sound picker"
                  style={styles.pickerCloseButton}
                >
                  <Ionicons name="close" size={22} color={colors.textMuted} />
                </TouchableOpacity>
              </RNView>
              <ScrollView style={styles.pickerSounds} showsVerticalScrollIndicator={false}>
              {TIMER_SOUNDS.map((sound) => (
                <TouchableOpacity
                  key={sound.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: soundPreference === sound.id }}
                  style={[
                    styles.pickerOption,
                    soundPreference === sound.id && { backgroundColor: colors.accentTint },
                  ]}
                  onPress={() => {
                    setTimerSound(sound.id);
                    if (sound.id !== 'none') {
                      playTimerSoundPreview(sound.id);
                    }
                    setShowTimerSoundPicker(false);
                  }}
                >
                  <RNView style={styles.pickerOptionLeft}>
                    <Ionicons
                      name={sound.id === 'none' ? 'volume-mute-outline' : sound.id === 'alarm' ? 'alarm-outline' : 'notifications-outline'}
                      size={20}
                      color={colors.actionText}
                      style={styles.pickerOptionIcon}
                    />
                    <RNView style={styles.pickerText}>
                      <Text style={[styles.pickerOptionLabel, { color: colors.text }]}>{sound.label}</Text>
                      <Text style={[styles.pickerOptionDesc, { color: colors.textMuted }]}>{sound.description}</Text>
                    </RNView>
                  </RNView>
                  {soundPreference === sound.id && (
                    <Ionicons name="checkmark" size={20} color={colors.actionText} />
                  )}
                </TouchableOpacity>
              ))}
              </ScrollView>
            </RNView>
          </RNView>
        </Modal>

        {/* Voice Picker Modal */}
        <Modal
          visible={showVoicePicker}
          transparent
          animationType="fade"
          onRequestClose={() => setShowVoicePicker(false)}
        >
          <RNView style={styles.modalOverlay}>
            <TapOutside onPress={() => setShowVoicePicker(false)} />
            <RNView style={[styles.pickerModal, { backgroundColor: colors.card }]}>
              <RNView style={styles.pickerModalHeader}>
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.pickerModalTitle, { color: colors.text }]}>AI voice</Text>
                <TouchableOpacity
                  onPress={() => setShowVoicePicker(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Close AI Voice picker"
                  style={styles.pickerCloseButton}
                >
                  <Ionicons name="close" size={22} color={colors.textMuted} />
                </TouchableOpacity>
              </RNView>
              <ScrollView style={styles.pickerSounds} showsVerticalScrollIndicator={false}>
                {TTS_VOICES.map((voiceOption) => (
                  <TouchableOpacity
                    key={voiceOption.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: ttsVoice === voiceOption.id }}
                    style={[
                      styles.pickerOption,
                      ttsVoice === voiceOption.id && { backgroundColor: colors.accentTint },
                    ]}
                    onPress={() => {
                      setTTSVoice(voiceOption.id);
                      setShowVoicePicker(false);
                    }}
                  >
                    <RNView style={styles.pickerOptionLeft}>
                      <Ionicons name="mic-outline" size={20} color={colors.actionText} style={styles.pickerOptionIcon} />
                      <RNView style={styles.pickerText}>
                        <Text style={[styles.pickerOptionLabel, { color: colors.text }]}>{voiceOption.name}</Text>
                        <Text style={[styles.pickerOptionDesc, { color: colors.textMuted }]}>{voiceOption.description}</Text>
                      </RNView>
                    </RNView>
                    {ttsVoice === voiceOption.id && (
                      <Ionicons name="checkmark" size={20} color={colors.actionText} />
                    )}
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </RNView>
          </RNView>
        </Modal>

        {/* Developer Section - development and preview builds only */}
        {SHOW_DEVELOPER_TOOLS && (
          <RNView style={styles.section}>
            <SectionHeader title="Developer" />
            <RNView style={[styles.menuGroup, groupSheet]}>
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => setShowDeveloper(!showDeveloper)}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityState={{ expanded: showDeveloper }}
              >
                <RNView style={styles.menuItemLeft}>
                  <RNView style={[styles.menuIconCircle, { backgroundColor: colors.surface2 }]}>
                    <Ionicons name="construct-outline" size={18} color={colors.text} />
                  </RNView>
                  <Text style={[styles.menuLabel, { color: colors.text }]}>
                    {showDeveloper ? 'Hide Developer Tools' : 'Show Developer Tools'}
                  </Text>
                </RNView>
                <Ionicons
                  name={showDeveloper ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={colors.textMuted}
                />
              </TouchableOpacity>
              {showDeveloper && (
                <>
                  <RNView style={[styles.menuDivider, { backgroundColor: colors.hairline }]} />
                  <MenuItem
                    icon="library-outline"
                    label="API Documentation"
                    onPress={handleOpenAPI}
                    colors={colors}
                  />
                  <RNView style={[styles.menuDivider, { backgroundColor: colors.hairline }]} />
                  <MenuItem
                    icon="link-outline"
                    label="API URL"
                    value={API_BASE_URL.replace('http://', '').replace('https://', '')}
                    colors={colors}
                  />
                  <RNView style={[styles.menuDivider, { backgroundColor: colors.hairline }]} />
                  <MenuItem
                    icon="bug-outline"
                    label="Test Sentry Error Reporting"
                    onPress={() => {
                      captureMessage('Test from Håfa Recipes Settings!', 'info', {
                        tags: { screen: 'settings', test: 'true' },
                        extra: { signedIn: Boolean(user) },
                      });
                      Alert.alert('Sent!', 'Test event sent to Sentry. Check your dashboard!');
                    }}
                    colors={colors}
                  />
                </>
              )}
            </RNView>
          </RNView>
        )}

        {/* About Section */}
        <RNView style={styles.section}>
          <SectionHeader title="About" />
          <Card>
            <RNView style={[styles.aboutHeader, stackAbout && styles.aboutHeaderStacked]}>
              <BrandMark size={58} style={{ backgroundColor: colors.backgroundElevated }} />
              <RNView style={styles.aboutText}>
                <Text style={[styles.aboutTitle, { color: colors.text }]}>
                  Håfa Recipes
                </Text>
                <Text style={[styles.aboutVersion, { color: colors.textMuted }]}>
                  Version {APP_VERSION}
                </Text>
              </RNView>
            </RNView>

            <Divider />

            <Text style={[styles.aboutDescription, { color: colors.textSecondary }]}>
              Transform cooking videos, recipe websites, and family recipe cards into
              detailed, structured recipes using AI.
            </Text>

            <Divider />

            <Text style={[styles.techLabel, { color: colors.textMuted }]}>
              Built for dependable cooking workflows
            </Text>
            <RNView style={styles.techList}>
              <Text style={[styles.techItem, { color: colors.textSecondary }]}>
                • AI-assisted transcription and recipe import
              </Text>
              <Text style={[styles.techItem, { color: colors.textSecondary }]}>
                • Photo scanning for printed and handwritten recipes
              </Text>
              <Text style={[styles.techItem, { color: colors.textSecondary }]}>
                • Safety-aware recipe and cooking help
              </Text>
            </RNView>
          </Card>
        </RNView>

        <RNView style={styles.section}>
          <SectionHeader title="Privacy" />
          <RNView style={[styles.menuGroup, groupSheet]}>
            <RNView style={styles.menuItem}>
              <Text style={[styles.menuLabel, { color: colors.text, marginRight: spacing.md }]}>
                Share usage analytics
              </Text>
              <Switch
                accessibilityLabel="Share usage analytics"
                value={shareAnalytics ?? true}
                disabled={shareAnalytics === null || savingAnalytics}
                onValueChange={toggleUsageAnalytics}
              />
            </RNView>
          </RNView>
          <Text style={[styles.sectionFooter, { color: colors.textSecondary }]}>
            We use PostHog to count screen visits and actions, such as starting Cook Mode.
            Events include a random app installation ID, device model and type, operating system,
            app version, and locale. Analytics never includes recipe content, search text, or
            your account information.
          </Text>
        </RNView>

        {/* Legal Section */}
        <RNView style={styles.section}>
          <SectionHeader title="Legal" />
          <RNView style={[styles.menuGroup, groupSheet]}>
            <MenuItem
              icon="document-text-outline"
              label="Privacy Policy"
              onPress={() => Linking.openURL(PRIVACY_URL)}
              colors={colors}
            />
            <RNView style={[styles.menuDivider, { backgroundColor: colors.hairline }]} />
            <MenuItem
              icon="chatbubble-ellipses-outline"
              label="Support"
              onPress={() => Linking.openURL(SUPPORT_URL)}
              colors={colors}
            />
            <RNView style={[styles.menuDivider, { backgroundColor: colors.hairline }]} />
            <MenuItem
              icon="globe-outline"
              label="Website"
              onPress={() => Linking.openURL(WEBSITE_URL)}
              colors={colors}
            />
          </RNView>
        </RNView>

        {/* Share App */}
        <RNView style={styles.section}>
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.shareAppButton, { backgroundColor: colors.tint }]}
            onPress={handleShareApp}
            activeOpacity={0.7}
          >
            <Ionicons name="heart-outline" size={20} color={colors.onTint} />
            <Text style={[styles.shareAppText, { color: colors.onTint }]}>Share App with Friends</Text>
          </TouchableOpacity>
        </RNView>

        {/* Account Actions - only for signed in users */}
        {isSignedIn && (
          <RNView style={styles.section}>
            <SectionHeader title="Account actions" />
            <RNView style={[styles.accountActionsCard, groupSheet]}>
              <TouchableOpacity
                accessibilityRole="button"
                style={styles.accountActionRow}
                onPress={handleSignOut}
                activeOpacity={0.7}
              >
                <RNView style={styles.accountActionLeft}>
                  <Ionicons name="log-out-outline" size={20} color={colors.text} />
                  <Text style={[styles.accountActionText, { color: colors.text }]}>Sign Out</Text>
                </RNView>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              <RNView style={[styles.accountDivider, { backgroundColor: colors.hairline }]} />

              <TouchableOpacity
                accessibilityRole="button"
                style={styles.accountActionRow}
                onPress={handleDeleteAccount}
                activeOpacity={0.7}
                disabled={isDeleting}
              >
                <RNView style={styles.accountActionLeft}>
                  {isDeleting ? (
                    <ActivityIndicator size="small" color={colors.textMuted} />
                  ) : (
                    <Ionicons name="trash-outline" size={20} color={colors.textMuted} />
                  )}
                  <Text style={[styles.accountActionText, { color: colors.textMuted }]}>
                    {isDeleting ? 'Deleting...' : 'Delete Account'}
                  </Text>
                </RNView>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>
            </RNView>
          </RNView>
        )}

        {/* Developer Attribution Footer */}
        <TouchableOpacity
          accessibilityRole="link"
          style={styles.developerFooter}
          onPress={async () => {
            try {
              const canOpen = await Linking.canOpenURL(DEVELOPER_URL);
              if (canOpen) {
                await Linking.openURL(DEVELOPER_URL);
              } else {
                Alert.alert('Unable to Open', `Visit ${DEVELOPER_URL} in your browser.`);
              }
            } catch (error) {
              Alert.alert('Unable to Open', `Visit ${DEVELOPER_URL} in your browser.`);
            }
          }}
          activeOpacity={0.7}
        >
          <Text style={[styles.developerText, { color: colors.textMuted }]}>
            Made in Guam by{' '}
            <Text style={[styles.developerLink, { color: colors.actionText }]}>
              Shimizu Technology
            </Text>
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Edit Profile Modal */}
      <Modal
        visible={showProfileModal}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowProfileModal(false)}
      >
        <RNView style={[styles.modalContainer, { backgroundColor: colors.background, paddingBottom: keyboardHeight }]}>
          {/* Modal Header */}
          <RNView style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <TouchableOpacity onPress={() => setShowProfileModal(false)} accessibilityRole="button" style={styles.modalHeaderButton}>
              <Text maxFontSizeMultiplier={1.3} style={[styles.modalCancel, { color: colors.actionText }]}>Cancel</Text>
            </TouchableOpacity>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.modalTitle, { color: colors.text }]}>Edit profile</Text>
            <TouchableOpacity
              onPress={handleSaveProfile}
              disabled={isSavingProfile}
              accessibilityRole="button"
              accessibilityLabel={isSavingProfile ? 'Saving profile' : 'Save profile'}
              style={[styles.modalHeaderButton, { alignItems: 'flex-end' }]}
              accessibilityState={{ disabled: isSavingProfile, busy: isSavingProfile }}
            >
              {isSavingProfile ? (
                <ActivityIndicator size="small" color={colors.actionText} />
              ) : (
                <Text maxFontSizeMultiplier={1.3} style={[styles.modalSave, { color: colors.actionText }]}>Save</Text>
              )}
            </TouchableOpacity>
          </RNView>

          {/* Form */}
          <ScrollView contentContainerStyle={[styles.modalContent, { paddingBottom: insets.bottom + spacing.lg }]} keyboardShouldPersistTaps="handled">
            <RNView style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>First Name</Text>
              <TextInput
                style={[styles.textInput, {
                  backgroundColor: colors.backgroundElevated,
                  color: colors.text,
                  borderColor: colors.border,
                }]}
                value={firstName}
                onChangeText={setFirstName}
                placeholder="Enter your first name"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="words"
                autoCorrect={false}
              />
            </RNView>

            <RNView style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Last Name</Text>
              <TextInput
                style={[styles.textInput, {
                  backgroundColor: colors.backgroundElevated,
                  color: colors.text,
                  borderColor: colors.border,
                }]}
                value={lastName}
                onChangeText={setLastName}
                placeholder="Enter your last name"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="words"
                autoCorrect={false}
              />
            </RNView>

            <Text style={[styles.profileHint, { color: colors.textSecondary }]}>
              Your name will appear on recipes you share publicly in Discover (e.g., "by {firstName || 'Your Name'}").
            </Text>
          </ScrollView>
        </RNView>
      </Modal>
    </View>
    </TextScaleContext.Provider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: layout.margin,
    paddingTop: layout.underHeader,
  },
  section: {
    marginBottom: spacing.xl,
  },
  recipeCountRow: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  recipeCountText: {
    fontSize: fontSize.sm,
  },
  menuGroup: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  menuItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.md,
    minHeight: 56,
  },
  menuItemLeft: {
    flex: 1,
    marginRight: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  menuIconCircle: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLabel: {
    flexShrink: 1,
    fontSize: fontSize.md,
  },
  menuSubLabel: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  sectionFooter: {
    fontSize: fontSize.xs,
    marginTop: spacing.sm,
    marginHorizontal: spacing.sm,
  },
  menuValue: {
    fontSize: fontSize.sm,
    maxWidth: 150,
  },
  menuArrow: {
    fontSize: 24,
    fontWeight: fontWeight.medium,
  },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.md + 34 + spacing.md,
  },
  aboutHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  aboutHeaderStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  aboutText: {
    flex: 1,
    minWidth: 0,
  },

  aboutTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  aboutVersion: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  aboutDescription: {
    fontSize: fontSize.md,
    lineHeight: 22,
  },
  techLabel: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  techList: {
    gap: spacing.xs,
  },
  techItem: {
    fontSize: fontSize.sm,
  },
  accountActionsCard: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  accountActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.md,
  },
  accountActionLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginRight: spacing.sm,
  },
  accountActionText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  accountDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.md + 20 + spacing.sm, // Align with text after icon
  },
  shareAppButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    minHeight: 50,
    borderRadius: radius.md,
  },
  shareAppText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  developerFooter: {
    alignItems: 'center',
    paddingVertical: spacing.lg,
    marginTop: spacing.md,
  },
  developerText: {
    fontSize: fontSize.sm,
  },
  developerLink: {
    fontWeight: fontWeight.medium,
  },
  // Modal styles
  modalContainer: {
    flex: 1,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.md,
    borderBottomWidth: 0,
  },
  modalHeaderButton: { minWidth: 56, minHeight: 44, justifyContent: 'center' },
  modalCancel: {
    fontSize: fontSize.md,
  },
  modalTitle: {
    flexShrink: 1,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  modalSave: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  modalContent: {
    padding: 16,
  },
  inputGroup: {
    marginBottom: spacing.lg,
  },
  inputLabel: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  textInput: {
    fontSize: fontSize.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  profileHint: {
    fontSize: fontSize.sm,
    lineHeight: 20,
    marginTop: spacing.md,
  },
  // Compact card styles for combined sections
  compactCard: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    overflow: 'hidden',
  },
  compactRow: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 8,
    paddingVertical: spacing.sm,
  },
  compactLabel: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  compactDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: spacing.xs,
  },
  // Segmented control styles
  segmentedControl: {
    flexDirection: 'row',
    borderRadius: radius.md,
    borderWidth: 0,
    overflow: 'hidden',
    padding: 3,
  },
  segmentedControlStacked: {
    flexDirection: 'column',
    gap: 4,
  },
  segmentedOption: {
    flex: 1,
    borderRadius: 8,
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: spacing.sm,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedOptionStacked: {
    flex: undefined,
    width: '100%',
  },
  segmentedFirst: {
    borderTopLeftRadius: radius.md - 1,
    borderBottomLeftRadius: radius.md - 1,
  },
  segmentedLast: {
    borderTopRightRadius: radius.md - 1,
    borderBottomRightRadius: radius.md - 1,
  },
  segmentedText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  // Picker row styles
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
  },
  pickerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  pickerText: {
    flex: 1,
    minWidth: 0,
  },
  pickerIcon: {
    fontSize: 24,
  },
  pickerLabel: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  pickerValue: {
    fontSize: fontSize.sm,
  },
  // Picker modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  pickerModal: {
    width: '100%',
    maxWidth: 340,
    borderRadius: radius.xl,
    padding: 16,
    maxHeight: '80%',
  },
  pickerModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  pickerModalTitle: {
    flexShrink: 1,
    flex: 1,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  pickerCloseButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerSounds: { flexGrow: 0, flexShrink: 1 },
  pickerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  pickerOptionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
  },
  pickerOptionIcon: {
    fontSize: 24,
  },
  pickerOptionLabel: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  pickerOptionDesc: {
    fontSize: fontSize.xs,
  },
});
