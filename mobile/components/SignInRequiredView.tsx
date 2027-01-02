import { Text } from '@/components/Themed';
import React from 'react';
import { ScrollView, View, StyleSheet, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import Ionicons from '@/components/Icon';
import { useColors } from '@/components/Themed';

interface SignInRequiredViewProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  message: string;
}

export function SignInRequiredView({ icon, title, message }: SignInRequiredViewProps) {
  const colors = useColors();
  const router = useRouter();

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.container}>
      <View style={[styles.iconContainer, { backgroundColor: colors.card }]}>
        <Ionicons name={icon} size={48} color={colors.actionText} />
      </View>
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
      <Text style={[styles.message, { color: colors.textMuted }]}>{message}</Text>
      <TouchableOpacity
        accessibilityRole="button" 
        style={[styles.signInButton, { backgroundColor: colors.tint }]}
        onPress={() => router.push('/(auth)/sign-in')}
        activeOpacity={0.8}
      >
        <Ionicons name="log-in-outline" size={20} color={colors.onTint} />
        <Text style={[styles.signInButtonText, { color: colors.onTint }]}>Sign in</Text>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button" 
        onPress={() => router.push('/(auth)/sign-up')}
        activeOpacity={0.7}
      >
        <Text style={[styles.createAccountText, { color: colors.actionText }]}>
          Don't have an account? <Text style={styles.createAccountBold}>Create one</Text>
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  iconContainer: {
    width: 96,
    height: 96,
    borderRadius: 48,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 24,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    marginBottom: 8,
    textAlign: 'center',
  },
  message: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
    marginBottom: 32,
  },
  signInButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 12,
    marginBottom: 16,
  },
  signInButtonText: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: '600',
  },
  createAccountText: {
    fontSize: 15,
  },
  createAccountBold: {
    fontWeight: '600',
  },
});
