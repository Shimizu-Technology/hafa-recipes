import Ionicons from '@/components/Icon';
import {
  ActivityIndicator,
  StyleSheet,
  TouchableOpacity,
  View as RNView,
} from 'react-native';

import { Button, Text, useColors } from '@/components/Themed';
import { fontSize, fontWeight, radius, spacing } from '@/constants/Colors';
import type { Collection } from '@/types/recipe';

type RecipeCollectionsCardProps = {
  collections: readonly Collection[];
  isLoading: boolean;
  onOpenCollection: (collectionId: string) => void;
  onManageCollections: () => void;
};

/** Shows the reverse links from a recipe to the user's collections. */
export function RecipeCollectionsCard({
  collections,
  isLoading,
  onOpenCollection,
  onManageCollections,
}: RecipeCollectionsCardProps) {
  const colors = useColors();

  return (
    <RNView style={styles.container}>
      {isLoading ? (
        <RNView style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.actionText} />
          <Text style={[styles.supportingText, { color: colors.textMuted }]}>
            Loading collections...
          </Text>
        </RNView>
      ) : collections.length > 0 ? (
        <RNView style={styles.collectionLinks}>
          {collections.map((collection) => (
            <TouchableOpacity
              key={collection.id}
              style={[styles.collectionLink, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => onOpenCollection(collection.id)}
              accessibilityRole="link"
              accessibilityLabel={`Open ${collection.name} collection`}
            >
              <Text style={styles.collectionEmoji}>{collection.emoji || '📁'}</Text>
              <Text style={[styles.collectionName, { color: colors.text }]}>
                {collection.name}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={colors.textMuted} />
            </TouchableOpacity>
          ))}
        </RNView>
      ) : (
        <Text style={[styles.supportingText, { color: colors.textMuted }]}>
          Keep related recipes together for quick access.
        </Text>
      )}
      <Button variant="secondary" onPress={onManageCollections}
        title={collections.length > 0 ? 'Add to another, or remove' : 'Add to a collection'}
        accessibilityLabel={collections.length > 0 ? 'Manage recipe collections' : 'Add recipe to a collection'} />
    </RNView>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.md },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  supportingText: {
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  collectionLinks: {
    gap: spacing.sm,
  },
  collectionLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 0,
    borderRadius: radius.md,
  },
  collectionEmoji: {
    fontSize: fontSize.md,
  },
  collectionName: {
    flex: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
});
