import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { loadFailed } from '@/lib/loadFailed';
import React, { useState } from 'react';
import {
  Modal,
  View as RNView,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSheetTop } from '@/hooks/useSheetTop';
import Ionicons from '@/components/Icon';

import { Button, Text, View, useColors } from './Themed';
import { useRecipeVersions, useRestoreRecipeVersion } from '@/hooks/useRecipes';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';

interface VersionHistoryModalProps {
  visible: boolean;
  onClose: () => void;
  recipeId: string;
  currentTitle?: string;
}

export default function VersionHistoryModal({
  visible,
  onClose,
  recipeId,
  currentTitle,
}: VersionHistoryModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const sheetTop = useSheetTop();
  const { data: versions, isLoading, isFetching, isError, errorUpdateCount, refetch } = useRecipeVersions(recipeId, visible);
  const failed = loadFailed({ isError, isLoading, errorUpdateCount });
  const restoreMutation = useRestoreRecipeVersion();
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const handleRestore = (version: { id: string; version_number: number; title: string | null }) => {
    Alert.alert(
      'Restore Version',
      `Restore to version ${version.version_number}?\n\nThis will save your current recipe as a new version before restoring.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          onPress: async () => {
            setRestoringId(version.id);
            try {
              await restoreMutation.mutateAsync({ recipeId, versionId: version.id });
              Alert.alert('Restored', `Recipe restored to version ${version.version_number}`);
              onClose();
            } catch (e: any) {
              Alert.alert('Couldn’t restore that version', e.message || 'Please try again.');
            } finally {
              setRestoringId(null);
            }
          },
        },
      ]
    );
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return 'Unknown date';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  const getChangeTypeIcon = (changeType: string) => {
    switch (changeType) {
      case 'initial':
        return 'star';
      case 'edit':
        return 'pencil';
      case 're-extract':
        return 'sparkles';
      default:
        return 'document';
    }
  };

  const getChangeTypeLabel = (changeType: string) => {
    switch (changeType) {
      case 'initial':
        return 'Original';
      case 'edit':
        return 'Edited';
      case 're-extract':
        return 'Imported again';
      default:
        return changeType;
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.container, { paddingTop: sheetTop }]}>
        {/* Header */}
        <RNView style={[styles.header, { borderBottomColor: colors.border }]}>
          <TouchableOpacity onPress={onClose} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close version history">
            <Ionicons name="close" size={24} color={colors.text} />
          </TouchableOpacity>
          <RNView style={styles.headerCenter}>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerTitle, { color: colors.text }]}>Version History</Text>
            {currentTitle && (
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.headerSubtitle, { color: colors.textMuted }]} numberOfLines={1}>
                {currentTitle}
              </Text>
            )}
          </RNView>
          <RNView style={styles.headerRight} />
        </RNView>

        {/* Content */}
        {isLoading && !failed ? (
          <RNView style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.actionText} />
            <Text style={[styles.loadingText, { color: colors.textMuted }]}>
              Loading versions...
            </Text>
          </RNView>
        ) : failed ? (
          <ScrollView contentContainerStyle={styles.emptyContainer}>
            <Ionicons name="alert-circle-outline" size={48} color={colors.error} />
            <Text style={[styles.emptyText, { color: colors.textMuted }]}>
              Couldn’t load the version history. Check your connection and try again.
            </Text>
            <Button title={isFetching ? 'Trying again…' : 'Try again'} disabled={isFetching} onPress={() => { void refetch(); }} />
          </ScrollView>
        ) : !versions || versions.length === 0 ? (
          <ScrollView contentContainerStyle={[styles.emptyContainer, { paddingBottom: insets.bottom + spacing.xl }]}>
            <Ionicons name="time-outline" size={48} color={colors.textMuted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>No Version History</Text>
            <Text style={[styles.emptyText, { color: colors.textMuted }]}>
              Versions are created when you edit a recipe or import it again
            </Text>
          </ScrollView>
        ) : (
          <ScrollView 
            style={styles.scrollView}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.xl }]}
          >
            {/* Current Version Notice */}
            <RNView style={[styles.currentNotice, { backgroundColor: colors.tint + '15' }]}>
              <Ionicons name="checkmark-circle" size={20} color={colors.actionText} />
              <Text style={[styles.currentNoticeText, { color: colors.actionText }]}>
                You are viewing the current version
              </Text>
            </RNView>

            {/* Version List */}
            {versions.map((version, index) => (
              <RNView
                key={version.id}
                style={[
                  styles.versionItem,
                  { 
                    backgroundColor: colors.backgroundSecondary,
                    borderColor: colors.border,
                  },
                ]}
              >
                <RNView style={styles.versionHeader}>
                  <RNView style={[styles.versionBadge, { backgroundColor: colors.tint + '20' }]}>
                    <Ionicons 
                      name={getChangeTypeIcon(version.change_type) as any} 
                      size={14} 
                      color={colors.actionText} 
                    />
                    <Text style={[styles.versionBadgeText, { color: colors.actionText }]}>
                      {getChangeTypeLabel(version.change_type)}
                    </Text>
                  </RNView>
                  <Text style={[styles.versionNumber, { color: colors.textMuted }]}>
                    v{version.version_number}
                  </Text>
                </RNView>

                <Text style={[styles.versionTitle, { color: colors.text }]} numberOfLines={2}>
                  {version.title || 'Untitled'}
                </Text>

                {version.change_summary && (
                  <RNView style={styles.versionSummaryContainer}>
                    {version.change_summary.split('\n').map((line, idx) => (
                      <Text key={idx} style={[styles.versionSummary, { color: colors.textMuted }]}>
                        {line}
                      </Text>
                    ))}
                  </RNView>
                )}

                <RNView style={styles.versionFooter}>
                  <Text style={[styles.versionDate, { color: colors.textMuted }]}>
                    {formatDate(version.created_at)}
                  </Text>
                  
                  <TouchableOpacity
                    style={[styles.restoreButton, { backgroundColor: colors.accentTint }]}
                    accessibilityRole="button" accessibilityLabel={`Restore version ${version.version_number}`}
                    accessibilityState={{ busy: restoringId === version.id }}
                    onPress={() => handleRestore(version)}
                    disabled={restoringId === version.id}
                  >
                    {restoringId === version.id ? (
                      <ActivityIndicator size="small" color={colors.actionText} />
                    ) : (
                      <>
                        <Ionicons name="refresh" size={16} color={colors.actionText} />
                        <Text style={[styles.restoreButtonText, { color: colors.actionText }]}>
                          Restore
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </RNView>
              </RNView>
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  closeButton: {
    padding: spacing.xs,
    minWidth: 44, minHeight: 44,
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
  },
  headerTitle: {
    textAlign: 'center',
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  headerSubtitle: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  headerRight: {
    minWidth: 44, minHeight: 44,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.md,
  },
  loadingText: {
    fontSize: fontSize.md,
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  emptyTitle: {
    textAlign: 'center',
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  emptyText: {
    fontSize: fontSize.md,
    textAlign: 'center',
    lineHeight: 22,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: spacing.md,
    gap: spacing.md,
  },
  currentNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
  },
  currentNoticeText: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  versionItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  versionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  versionBadge: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
  },
  versionBadgeText: {
    flexShrink: 1,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  versionNumber: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  versionTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
  },
  versionSummaryContainer: {
    marginBottom: spacing.sm,
  },
  versionSummary: {
    fontSize: fontSize.sm,
    lineHeight: 18,
  },
  versionFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  versionDate: {
    fontSize: fontSize.xs,
  },
  restoreButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 0,
  },
  restoreButtonText: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
});

