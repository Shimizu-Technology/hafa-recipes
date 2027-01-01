/**
 * Grocery List Join Screen
 * 
 * Handles deep links for joining a shared grocery list.
 * Shows preview of the list and confirmation before joining.
 */

import React from 'react';
import {
  StyleSheet,
  TouchableOpacity,
  View as RNView,
  ActivityIndicator,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { useAuth } from '@clerk/expo';

import { View, Text, useColors } from '@/components/Themed';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { haptics } from '@/utils/haptics';
import { inviteEntry } from '@/lib/authProtection';
import { useInvitePreview, useJoinGroceryList } from '@/hooks/useGrocery';

export default function JoinGroceryListScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { isSignedIn } = useAuth();

  const { data: preview, isLoading, isError, isFetching, refetch } = useInvitePreview(code || '', !!code && !!isSignedIn);
  const joinMutation = useJoinGroceryList();

  const handleJoin = async () => {
    if (!code) return;
    
    try {
      haptics.success();
      await joinMutation.mutateAsync(code);
      router.replace('/(tabs)/grocery');
    } catch (error) {
      console.error('Error joining list:', error);
      haptics.warning();
    }
  };

  const handleCancel = () => {
    haptics.light();
    // Opened straight from the link, or after signing in, there may be nothing under it.
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/grocery');
  };

  // Not signed in
  if (!isSignedIn) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <RNView style={styles.content}>
          <RNView style={[styles.iconCircle, { backgroundColor: colors.warning + '20' }]}>
            <Ionicons name="person-outline" size={48} color={colors.warning} />
          </RNView>
          <Text style={[styles.title, { color: colors.text }]}>Sign in required</Text>
          <Text style={[styles.description, { color: colors.textMuted }]}>
            You need to sign in before you can join a shared grocery list.
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.primaryButton, { backgroundColor: colors.tint }]}
            // In place of this page: signing in opens the invite again, and a second one would wait underneath.
            onPress={() => router.replace({ pathname: '/(auth)/sign-in', params: code ? { entry: inviteEntry(code) } : {} })}
          >
            <Text style={[styles.primaryButtonText, { color: colors.onTint }]}>Sign in</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.secondaryButton, { borderColor: colors.border }]}
            onPress={handleCancel}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.textMuted }]}>Cancel</Text>
          </TouchableOpacity>
        </RNView>
      </View>
    );
  }

  // Loading
  if (isLoading) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <RNView style={styles.content}>
          <ActivityIndicator size="large" color={colors.actionText} />
          <Text style={[styles.loadingText, { color: colors.textMuted }]}>
            Loading invite...
          </Text>
        </RNView>
      </View>
    );
  }

  // The server answers for an invite that's wrong or used up. An error only means it couldn't be asked.
  if (isError) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <RNView style={styles.content}>
          <RNView style={[styles.iconCircle, { backgroundColor: colors.warning + '20' }]}>
            <Ionicons name="cloud-offline-outline" size={48} color={colors.warning} />
          </RNView>
          <Text style={[styles.title, { color: colors.text }]}>Couldn’t open this invite</Text>
          <Text style={[styles.description, { color: colors.textMuted }]}>
            Check your connection and try again. The invite itself may be fine.
          </Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Try again" accessibilityState={{ busy: isFetching, disabled: isFetching }} disabled={isFetching}
            style={[styles.primaryButton, { backgroundColor: colors.tint }]} onPress={() => { void refetch(); }}>
            {isFetching ? <ActivityIndicator size="small" color={colors.onTint} /> : <Text style={[styles.primaryButtonText, { color: colors.onTint }]}>Try again</Text>}
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" style={[styles.secondaryButton, { borderColor: colors.border }]} onPress={() => router.replace('/(tabs)/grocery')}>
            <Text style={[styles.secondaryButtonText, { color: colors.textMuted }]}>Go to grocery list</Text>
          </TouchableOpacity>
        </RNView>
      </View>
    );
  }

  if (!preview?.is_valid) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <RNView style={styles.content}>
          <RNView style={[styles.iconCircle, { backgroundColor: colors.error + '20' }]}>
            <Ionicons name="close-circle-outline" size={48} color={colors.error} />
          </RNView>
          <Text style={[styles.title, { color: colors.text }]}>This invite has ended</Text>
          <Text style={[styles.description, { color: colors.textMuted }]}>
            Each invite works once and lasts 7 days. Ask for a new link.
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.primaryButton, { backgroundColor: colors.tint }]}
            onPress={() => router.replace('/(tabs)/grocery')}
          >
            <Text style={[styles.primaryButtonText, { color: colors.onTint }]}>Go to grocery list</Text>
          </TouchableOpacity>
        </RNView>
      </View>
    );
  }

  // Already a member
  if (preview.already_member) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <RNView style={styles.content}>
          <RNView style={[styles.iconCircle, { backgroundColor: colors.success + '20' }]}>
            <Ionicons name="checkmark-circle-outline" size={48} color={colors.success} />
          </RNView>
          <Text style={[styles.title, { color: colors.text }]}>Already a member!</Text>
          <Text style={[styles.description, { color: colors.textMuted }]}>
            You're already a member of this grocery list.
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            style={[styles.primaryButton, { backgroundColor: colors.tint }]}
            onPress={() => router.replace('/(tabs)/grocery')}
          >
            <Text style={[styles.primaryButtonText, { color: colors.onTint }]}>Go to grocery list</Text>
          </TouchableOpacity>
        </RNView>
      </View>
    );
  }

  // Show invite preview
  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <RNView style={styles.content}>
        <RNView style={[styles.iconCircle, { backgroundColor: colors.tint + '20' }]}>
          <Ionicons name="cart-outline" size={48} color={colors.actionText} />
        </RNView>
        
        <Text style={[styles.title, { color: colors.text }]}>
          You're invited!
        </Text>
        
        <Text style={[styles.description, { color: colors.textMuted }]}>
          {preview.created_by_name || 'Someone'} invited you to shop together.
        </Text>

        {/* Members preview */}
        <RNView style={[styles.membersCard, { backgroundColor: colors.backgroundSecondary }]}>
          <Text style={[styles.membersTitle, { color: colors.text }]}>
            Current members ({preview.member_count})
          </Text>
          {preview.members.map((name, index) => (
            <RNView key={index} style={styles.memberRow}>
              <RNView style={[styles.memberAvatar, { backgroundColor: colors.tint + '20' }]}>
                <Ionicons name="person" size={16} color={colors.actionText} />
              </RNView>
              <Text style={[styles.memberName, { color: colors.text }]}>
                {name}
              </Text>
            </RNView>
          ))}
        </RNView>

        <Text style={[styles.hint, { color: colors.textMuted }]}>
          Your personal grocery items will be saved and can be restored if you leave later.
        </Text>

        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.primaryButton, { backgroundColor: colors.tint }]}
          accessibilityLabel="Join list"
          accessibilityState={{ busy: joinMutation.isPending, disabled: joinMutation.isPending }}
          onPress={handleJoin}
          disabled={joinMutation.isPending}
        >
          {joinMutation.isPending ? (
            <ActivityIndicator size="small" color={colors.onTint} />
          ) : (
            <>
              <Ionicons name="people" size={20} color={colors.onTint} style={{ marginRight: 8 }} />
              <Text style={[styles.primaryButtonText, { color: colors.onTint }]}>Join list</Text>
            </>
          )}
        </TouchableOpacity>

        {joinMutation.isError && (
          <Text style={[styles.errorText, { color: colors.error }]}>
            Couldn’t join the list. Check your connection and try again.
          </Text>
        )}

        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.secondaryButton, { borderColor: colors.border }]}
          onPress={handleCancel}
          disabled={joinMutation.isPending}
        >
          <Text style={[styles.secondaryButtonText, { color: colors.textMuted }]}>
            Not now
          </Text>
        </TouchableOpacity>
      </RNView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  iconCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xl,
  },
  title: {
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  description: {
    fontSize: fontSize.md,
    textAlign: 'center',
    lineHeight: 24,
    marginBottom: spacing.xl,
  },
  loadingText: {
    fontSize: fontSize.md,
    marginTop: spacing.lg,
  },
  membersCard: {
    width: '100%',
    padding: spacing.lg,
    borderRadius: radius.lg,
    marginBottom: spacing.lg,
  },
  membersTitle: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.md,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  memberAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm,
  },
  memberName: {
    fontSize: fontSize.md,
  },
  hint: {
    fontSize: fontSize.sm,
    textAlign: 'center',
    marginBottom: spacing.xl,
    lineHeight: 20,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.md,
  },
  primaryButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  secondaryButton: {
    width: '100%',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
  },
  secondaryButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  errorText: {
    fontSize: fontSize.sm,
    marginBottom: spacing.md,
    textAlign: 'center',
  },
});
