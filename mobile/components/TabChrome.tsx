import React from 'react';
import { Image, StyleSheet, TouchableOpacity, View as RNView } from 'react-native';
import Ionicons from '@/components/Icon';
import { useUser } from '@clerk/expo';
import { useRouter } from 'expo-router';

import { useColors } from '@/components/Themed';
import { radius } from '@/constants/Colors';
import { hasProfilePhoto } from '@/lib/settingsProfile';

/** Link the current account identity to the root Settings screen. */
export function AccountHeaderButton() {
  const colors = useColors();
  const router = useRouter();
  const { isSignedIn, user } = useUser();
  const label = isSignedIn ? 'Open account and settings' : 'Open sign in and settings';

  return (
    <TouchableOpacity
      style={styles.accountButton}
      onPress={() => router.push('/settings')}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
    >
      {isSignedIn && hasProfilePhoto(user) ? (
        <Image source={{ uri: user.imageUrl }} style={styles.accountImage} accessibilityIgnoresInvertColors />
      ) : (
        // A person, not an initial: a lone "Q" in a circle read as Search. An icon also never outgrows the circle.
        <RNView style={[styles.accountCircle, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
          <Ionicons name={isSignedIn ? 'person' : 'person-outline'} size={18} color={colors.text} />
        </RNView>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  accountButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.full,
    overflow: 'hidden',
  },
  accountImage: {
    width: 36,
    height: 36,
    borderRadius: radius.full,
  },
  accountCircle: {
    width: 36,
    height: 36,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.full,
  },
});
