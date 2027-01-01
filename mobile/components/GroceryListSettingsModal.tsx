import { TextInput } from '@/components/Themed';
/**
 * Household sharing for the grocery list and pantry
 * 
 * Allows users to share their grocery list with others.
 */

import React, { useState } from 'react';
import {
  Modal,
  StyleSheet,
  TouchableOpacity,
  View as RNView,
  Share,
  Alert,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import Ionicons from '@/components/Icon';
import * as Clipboard from 'expo-clipboard';

import { View, Text, useColors } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { haptics } from '@/utils/haptics';
import {
  useGroceryListInfo,
  useCreateGroceryInvite,
  useLeaveGroceryList,
  useRemoveGroceryMember,
  useJoinGroceryList,
} from '@/hooks/useGrocery';

interface GroceryListSettingsModalProps {
  isVisible: boolean;
  onClose: () => void;
}

export default function GroceryListSettingsModal({
  isVisible,
  onClose,
}: GroceryListSettingsModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [copiedCode, setCopiedCode] = useState(false);
  const [joinCode, setJoinCode] = useState('');

  const { data: listInfo, isLoading: isLoadingInfo } = useGroceryListInfo();
  const createInviteMutation = useCreateGroceryInvite();
  const leaveListMutation = useLeaveGroceryList();
  const removeMemberMutation = useRemoveGroceryMember();
  const joinMutation = useJoinGroceryList();

  const handleShareList = async () => {
    try {
      haptics.light();
      const invite = await createInviteMutation.mutateAsync();
      
      // Keep it simple - make the code prominent and easy to copy
      await Share.share({
        message: `Join my household groceries and pantry on Håfa Recipes!\n\nOpen your invite:\n${invite.deep_link}\n\nOr enter this code: ${invite.invite_code}\n\nOpen the app → Grocery → Share → "Join a household" → Enter the code above`,
      });
    } catch (error) {
      console.error('Error creating invite:', error);
      Alert.alert('Couldn’t create an invite', 'Check your connection and try again.');
    }
  };

  const handleCopyCode = async () => {
    try {
      haptics.light();
      const invite = await createInviteMutation.mutateAsync();
      await Clipboard.setStringAsync(invite.invite_code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch (error) {
      console.error('Error copying code:', error);
      Alert.alert('Couldn’t copy the code', 'Check your connection and try again.');
    }
  };

  const handleLeaveList = () => {
    Alert.alert(
      'Leave this household?',
      'Your personal grocery items and private pantry will be available again. Items in the household pantry stay with the household.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Leave',
          style: 'destructive',
          onPress: async () => {
            try {
              haptics.warning();
              await leaveListMutation.mutateAsync();
              onClose();
              Alert.alert('You left the household', 'Your personal groceries and pantry are available again.');
            } catch (error) {
              console.error('Error leaving list:', error);
              Alert.alert('Couldn’t leave the household', 'Check your connection and try again.');
            }
          },
        },
      ]
    );
  };

  const handleRemoveMember = (userId: string, displayName: string | null) => {
    Alert.alert(
      'Remove this person?',
      `Remove ${displayName || 'this person'} from the household?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              haptics.warning();
              await removeMemberMutation.mutateAsync(userId);
            } catch (error) {
              console.error('Error removing member:', error);
              Alert.alert('Couldn’t remove this person', 'Check your connection and try again.');
            }
          },
        },
      ]
    );
  };

  const handleJoinWithCode = async () => {
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      Alert.alert('Enter a code', 'Type the invite code to join that household.');
      return;
    }

    try {
      await joinMutation.mutateAsync(code);
      haptics.success();
      setJoinCode('');
      onClose();
      Alert.alert('Household joined', 'The shared grocery list and pantry are now available. Your private pantry stays yours.');
    } catch (error: any) {
      console.error('Error joining list:', error);
      const message = error?.response?.data?.detail || 'Check the code and your connection, then try again.';
      Alert.alert('Couldn’t join that household', message);
      haptics.warning();
    }
  };

  const isShared = listInfo?.is_shared ?? false;
  const members = listInfo?.members ?? [];
  const canManage = members.find((member) => member.is_you)?.role !== 'member';

  const handleClose = () => {
    Keyboard.dismiss();
    onClose();
  };

  return (
    <Modal
      visible={isVisible}
      animationType="slide"
      transparent={true}
      onRequestClose={handleClose}
    >
        <RNView style={styles.overlay}>
          <TapOutside onPress={handleClose} />
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
              style={[
                styles.container,
                {
                  backgroundColor: colors.background,
                  paddingBottom: insets.bottom + spacing.md,
                },
              ]}
            >
              {/* Header */}
              <RNView style={[styles.header, { borderBottomColor: colors.border }]}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerTitle, { color: colors.text }]}>
                  Household sharing
                </Text>
                <TouchableOpacity onPress={handleClose} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close household settings">
                  <Ionicons name="close" size={24} color={colors.textMuted} />
                </TouchableOpacity>
              </RNView>

              <ScrollView 
                style={styles.content} 
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
            {isLoadingInfo ? (
              <ActivityIndicator size="large" color={colors.actionText} style={styles.loader} />
            ) : (
              <>
                {/* Share Section */}
                <RNView style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>
                    Invite someone
                  </Text>
                  <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>
                    One invite shares the grocery list and household pantry. Members can shop and keep track of food together. Your personal pantry stays private until you copy items over.
                  </Text>

                  {canManage ? <RNView style={styles.buttonRow}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      style={[styles.shareButton, { backgroundColor: colors.tint }]}
                      accessibilityLabel="Share invite"
                      accessibilityState={{ busy: createInviteMutation.isPending, disabled: createInviteMutation.isPending }}
                      onPress={handleShareList}
                      disabled={createInviteMutation.isPending}
                    >
                      {createInviteMutation.isPending ? (
                        <ActivityIndicator size="small" color={colors.onTint} />
                      ) : (
                        <>
                          <Ionicons name="share-outline" size={20} color={colors.onTint} />
                          <Text style={[styles.shareButtonText, { color: colors.onTint }]}>Share invite</Text>
                        </>
                      )}
                    </TouchableOpacity>

                    <TouchableOpacity
                      accessibilityRole="button"
                      style={[styles.copyButton, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
                      onPress={handleCopyCode}
                      disabled={createInviteMutation.isPending}
                    >
                      <Ionicons 
                        name={copiedCode ? 'checkmark' : 'copy-outline'} 
                        size={20} 
                        color={copiedCode ? colors.success : colors.actionText} 
                      />
                      <Text style={[styles.copyButtonText, { color: copiedCode ? colors.success : colors.actionText }]}>
                        {copiedCode ? 'Copied!' : 'Copy code'}
                      </Text>
                    </TouchableOpacity>
                  </RNView> : <Text style={{ color: colors.textMuted }}>A household manager can invite new members.</Text>}
                </RNView>

                {/* Join a household */}
                <RNView style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>
                    Join a household
                  </Text>
                  <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>
                    Have an invite code? Join that household’s groceries and pantry. Your private pantry remains yours.
                  </Text>

                  <RNView style={styles.joinRow}>
                    <TextInput
                      style={[
                        styles.joinInput,
                        {
                          backgroundColor: colors.backgroundSecondary,
                          borderColor: colors.border,
                          color: colors.text,
                        },
                      ]}
                      placeholder="Invite code"
                      accessibilityLabel="Invite code"
                      placeholderTextColor={colors.textMuted}
                      value={joinCode}
                      onChangeText={setJoinCode}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={12}
                    />
                    <TouchableOpacity
                      accessibilityRole="button" accessibilityLabel="Join household with this code" accessibilityState={{ busy: joinMutation.isPending, disabled: !joinCode.trim() || joinMutation.isPending }}
                      style={[
                        styles.joinButton,
                        { 
                          backgroundColor: joinCode.trim() ? colors.tint : colors.border,
                        },
                      ]}
                      onPress={handleJoinWithCode}
                      disabled={!joinCode.trim() || joinMutation.isPending}
                    >
                      {joinMutation.isPending ? (
                        <ActivityIndicator size="small" color={joinCode.trim() ? colors.onTint : colors.textMuted} />
                      ) : (
                        <Text style={[styles.joinButtonText, { color: joinCode.trim() ? colors.onTint : colors.textMuted }]}>Join</Text>
                      )}
                    </TouchableOpacity>
                  </RNView>
                </RNView>

                {/* Members Section */}
                <RNView style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>
                    {isShared ? 'Members' : 'Just you'}
                  </Text>
                  
                  {members.map((member) => (
                    <RNView
                      key={member.user_id}
                      style={[styles.memberRow, { backgroundColor: colors.backgroundSecondary }]}
                    >
                      <RNView style={[styles.memberAvatar, { backgroundColor: colors.tint + '20' }]}>
                        <Ionicons name="person" size={20} color={colors.actionText} />
                      </RNView>
                      <RNView style={styles.memberInfo}>
                        <Text style={[styles.memberName, { color: colors.text }]}>
                          {member.display_name || 'A chef'}
                          {member.is_you && ' (you)'}
                        </Text>
                        <Text style={[styles.memberJoined, { color: colors.textMuted }]}>
                          Joined {new Date(member.joined_at).toLocaleDateString()}
                        </Text>
                      </RNView>
                      {canManage && !member.is_you && member.role !== 'manager' && (
                        <TouchableOpacity
                          accessibilityRole="button" accessibilityLabel={`Remove ${member.display_name || 'this member'} from the household`}
                          onPress={() => handleRemoveMember(member.user_id, member.display_name)}
                          style={styles.removeButton}
                          disabled={removeMemberMutation.isPending}
                        >
                          <Ionicons name="close-circle" size={24} color={colors.error} />
                        </TouchableOpacity>
                      )}
                    </RNView>
                  ))}
                </RNView>

                {/* Leave Section (only if shared) */}
                {isShared && (
                  <RNView style={styles.section}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      style={[styles.leaveButton, { borderColor: colors.error }]}
                      accessibilityLabel="Leave household"
                      accessibilityState={{ busy: leaveListMutation.isPending, disabled: leaveListMutation.isPending }}
                      onPress={handleLeaveList}
                      disabled={leaveListMutation.isPending}
                    >
                      {leaveListMutation.isPending ? (
                        <ActivityIndicator size="small" color={colors.error} />
                      ) : (
                        <>
                          <Ionicons name="exit-outline" size={20} color={colors.error} />
                          <Text style={[styles.leaveButtonText, { color: colors.error }]}>
                            Leave household
                          </Text>
                        </>
                      )}
                    </TouchableOpacity>
                    <Text style={[styles.leaveHint, { color: colors.textMuted }]}>
                      Household pantry items stay with the household. Your private pantry remains yours.
                    </Text>
                  </RNView>
                )}
              </>
            )}
              </ScrollView>
            </KeyboardAvoidingView>
        </RNView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  container: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '80%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  headerTitle: {
    flexShrink: 1,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: spacing.lg,
  },
  loader: {
    marginTop: spacing.xl,
  },
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
  },
  sectionDescription: {
    fontSize: fontSize.sm,
    marginBottom: spacing.md,
    lineHeight: 20,
  },
  // Side by side while both fit, otherwise one above the other.
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  shareButton: {
    flexGrow: 1,
    maxWidth: '100%',
    minHeight: 48,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
  },
  shareButtonText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  copyButton: {
    flexGrow: 1,
    maxWidth: '100%',
    minHeight: 48,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  copyButtonText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  joinRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  joinInput: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 200,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    letterSpacing: 1,
  },
  joinButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  joinButton: {
    minWidth: 88,
    flexGrow: 1,
    paddingHorizontal: spacing.md,
    minHeight: 48,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.sm,
  },
  memberAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberInfo: {
    flex: 1,
    marginLeft: spacing.md,
  },
  memberName: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  memberJoined: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  removeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  leaveButtonText: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  leaveHint: {
    fontSize: fontSize.xs,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
});
