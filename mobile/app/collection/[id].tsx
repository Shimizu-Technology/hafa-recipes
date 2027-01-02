import { loadFailed } from '@/lib/loadFailed';
import { fontFamily } from '@/constants/Colors';
/**
 * Collection detail screen - shows all recipes in a collection.
 */

import { useState, useCallback, useRef, useLayoutEffect, useMemo } from 'react';
import { useAuth } from '@clerk/expo';
import {
  StyleSheet,
  FlatList,
  TouchableOpacity,
  RefreshControl,
  View as RNView,
  ActivityIndicator,
  Alert,
  useWindowDimensions,
  ScrollView,
} from 'react-native';
import { useRouter, useLocalSearchParams, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';

import { View, Text, Button, useColors } from '@/components/Themed';
import CreateCollectionModal from '@/components/CreateCollectionModal';
import RecipePickerModal from '@/components/RecipePickerModal';
import { HeaderMenuButton, headerRightOptions } from '@/components/chrome/HeaderButton';
import { useAddToCollection, useCollectionRecipes, useCollections, useRemoveFromCollection } from '@/hooks/useCollections';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { CollectionRecipe, RecipeListItem } from '@/types/recipe';
import { layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { haptics } from '@/utils/haptics';
import { getRecipeSourcePresentation } from '@/lib/recipeSource';
import { AnimatedListItem, ScalePressable } from '@/components/Animated';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import { recipeCardAccessibilityLabel } from '@/lib/recipeCardLabel';

const GRID_GAP = layout.gridGap;

/** Collection photo grid: 2 columns (1 at large text), like the Library grid, with time and servings. */
function useCardWidth() {
  const { width, fontScale } = useWindowDimensions();
  const content = Math.min(width, 720) - layout.margin * 2;
  return fontScale >= 1.3 ? content : (content - GRID_GAP) / 2;
}

/** Render a recipe card within a collection. */
export function RecipeCard({
  recipe,
  onPress,
  onRemove,
  colors,
}: {
  recipe: CollectionRecipe;
  onPress: () => void;
  onRemove: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  const { label: sourceLabel } = getRecipeSourcePresentation(recipe.source_type);
  const width = useCardWidth();
  const titleLines = useWindowDimensions().fontScale >= 1.6 ? 5 : 2;
  const facts = [
    recipe.total_time ? { icon: 'time-outline' as const, text: recipe.total_time } : null,
    recipe.servings ? { icon: 'people-outline' as const, text: String(recipe.servings) } : null,
  ].filter(Boolean) as { icon: 'time-outline' | 'people-outline'; text: string }[];

  return (
    <RNView style={[styles.card, { width }]}>
      <ScalePressable
        style={[styles.sheet, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={recipeCardAccessibilityLabel({
          title: recipe.title,
          reviewState: recipe.review_state,
          totalTime: recipe.total_time,
          servings: recipe.servings,
          sourceLabel,
        })}
        // The card groups its children for VoiceOver, so expose Remove as an action.
        accessibilityActions={[{ name: 'remove', label: 'Remove from collection' }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'remove') onRemove();
        }}
      >
        <RecipeThumbnail
          uri={recipe.thumbnail_url}
          style={[styles.thumbnail, { backgroundColor: colors.surface2 }]}
          accessibilityLabel={`${recipe.title} photo`}
        />
        <RNView style={styles.cardBody}>
        <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={titleLines}>
          {recipe.title}
        </Text>
        {(facts.length > 0 || Boolean(sourceLabel)) && <RNView style={styles.metaRow}>
          {facts.length ? facts.map((fact) => (
            <RNView key={fact.icon} style={styles.metaItem}>
              <Ionicons name={fact.icon} size={14} color={colors.textSecondary} />
              <Text style={[styles.metaText, { color: colors.textSecondary }]}>{fact.text}</Text>
            </RNView>
          )) : <Text style={[styles.metaText, { color: colors.textSecondary }]}>{sourceLabel}</Text>}
        </RNView>}
        </RNView>
      </ScalePressable>
      {/* A solid circle stays readable on any photo; Remove still asks first. */}
      <TouchableOpacity
        style={styles.removeButton}
        onPress={onRemove}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${recipe.title} from collection`}
      >
        <RNView style={[styles.removeCircle, { backgroundColor: colors.photoButton }]}>
          <Ionicons name="close" size={16} color={colors.text} />
        </RNView>
      </TouchableOpacity>
    </RNView>
  );
}

export default function CollectionDetailScreen() {
  const { id: idParam } = useLocalSearchParams<{ id: string | string[] }>();
  const id = typeof idParam === 'string' && idParam.trim() ? idParam : '';
  const { userId } = useAuth();
  // Another collection or account starts over, so a sheet opened for this one never stays open on it.
  return <CollectionDetailContent key={`${userId}:${id}`} id={id} />;
}

function CollectionDetailContent({ id }: { id: string }) {
  const router = useRouter();
  const { userId } = useAuth();
  const committedScope = useMemo(() => ({ userId, id }), [userId, id]);
  const scope = useRef<typeof committedScope | null>(null);
  useLayoutEffect(() => {
    scope.current = committedScope;
    return () => { if (scope.current === committedScope) scope.current = null; };
  }, [committedScope]);
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const largeText = useWindowDimensions().fontScale >= 1.3;

  const [showEditModal, setShowEditModal] = useState(false);
  const [showAddRecipes, setShowAddRecipes] = useState(false);

  // Get collection details
  const collectionsQuery = useCollections(!!id);
  const { data: collections } = collectionsQuery;
  const collection = collections?.find(c => c.id === id);

  // Get recipes in collection
  const {
    data: recipes,
    isLoading,
    isFetching,
    isError: recipesError,
    errorUpdateCount,
    refetch,
  } = useCollectionRecipes(id, !!collection);
  const isError = loadFailed({ isError: recipesError, isLoading, errorUpdateCount });
  const collectionFailed = loadFailed(collectionsQuery);
  const { isPullRefreshing, onPullRefresh } = usePullToRefresh(
    () => Promise.all([collectionsQuery.refetch(), refetch()]),
  );

  const addToCollection = useAddToCollection();
  const removeFromCollection = useRemoveFromCollection();
  const existingRecipeIds = useMemo(() => new Set((recipes ?? []).map(r => r.id)), [recipes]);

  const handleAddRecipes = useCallback(async (selected: RecipeListItem[]) => {
    const failed: RecipeListItem[] = [];
    for (const item of selected) {
      // Signed out or on another collection meanwhile: there is no one left here to tell.
      if (scope.current !== committedScope) return [];
      try {
        await addToCollection.mutateAsync({ collectionId: id, recipeId: item.id });
      } catch {
        failed.push(item);
      }
    }
    if (scope.current !== committedScope) return [];
    if (failed.length === 0) haptics.success();
    return failed;
  }, [addToCollection, committedScope, id]);

  const handleRemoveRecipe = useCallback((recipeId: string, recipeTitle: string) => {
    Alert.alert(
      'Remove from collection',
      `Remove "${recipeTitle}" from this collection?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (scope.current !== committedScope) return;
            removeFromCollection.mutate({ collectionId: id, recipeId }, {
              onError: () => {
                if (scope.current === committedScope) {
                  Alert.alert('Couldn’t remove recipe', 'Refresh this collection and try again. Your recipe remains in your library.');
                }
              },
            });
          },
        },
      ]
    );
  }, [id, userId, removeFromCollection, committedScope]);

  const leaveCollection = () => {
    router.replace('/history');
  };

  const renderItem = ({ item, index }: { item: CollectionRecipe; index: number }) => (
    <AnimatedListItem index={index} delay={40}>
      <RecipeCard
        recipe={item}
        colors={colors}
        onPress={() => {
          haptics.light();
          router.push(`/recipe/${item.id}`);
        }}
        onRemove={() => {
          haptics.warning();
          handleRemoveRecipe(item.id, item.title);
        }}
      />
    </AnimatedListItem>
  );

  const ListEmpty = () => (
    <RNView style={styles.emptyContainer}>
      <Ionicons name="folder-open-outline" size={64} color={colors.textMuted} />
      <Text style={[styles.emptyTitle, { color: colors.text }]}>
        No recipes yet
      </Text>
      <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
        Pick recipes from your library to add them here.
      </Text>
      <Button title="Add recipes" onPress={() => setShowAddRecipes(true)} style={{ marginTop: spacing.lg }} />
    </RNView>
  );

  if (!collection) {
    return (
      <View collapsable={false} style={styles.container}>
        <Stack.Screen options={{ headerLargeTitleEnabled: true, headerLargeTitleStyle: { fontFamily: fontFamily.display, color: colors.text, fontSize: 34 }, headerTitle: 'Collection' }} />
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.loadingContainer}>
          {id && collectionsQuery.isLoading && !collectionFailed ? <ActivityIndicator size="large" color={colors.actionText} /> : (
            <>
              <Text style={[styles.emptyTitle, { color: colors.text }]} accessibilityRole="alert">
                {id && collectionFailed ? 'Couldn’t load this collection' : 'Collection unavailable'}
              </Text>
              <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
                {id && collectionFailed ? 'Check your connection and try again.' : 'It may have been deleted or belong to another account.'}
              </Text>
              {id && collectionFailed && <Button title={collectionsQuery.isFetching ? 'Trying again…' : 'Try again'}
                disabled={collectionsQuery.isFetching} onPress={() => { void collectionsQuery.refetch(); }} />}
              <Button title="Back to library" onPress={leaveCollection} variant="outline" />
            </>
          )}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Stack.Screen
        options={{
          headerTitle: 'Collection', headerLargeTitleEnabled: false,
          ...headerRightOptions(() => (
            <HeaderMenuButton
              accessibilityLabel="Collection options"
              actions={[
                { title: 'Add recipes', onPress: () => setShowAddRecipes(true) },
                { title: 'Edit collection', onPress: () => setShowEditModal(true) },
              ]}
            />
          )),
        }}
      />

      {/* Edit Collection Modal */}
      <CreateCollectionModal
        visible={showEditModal}
        onClose={() => setShowEditModal(false)}
        editingCollection={collection}
        onDeleted={leaveCollection}
      />

      {/* Add Recipes from Library Modal */}
      <RecipePickerModal
        visible={showAddRecipes}
        onClose={() => setShowAddRecipes(false)}
        title={`Add to “${collection.name}”`}
        scopes={['all', 'mine', 'saved']}
        alreadyAddedIds={existingRecipeIds}
        onAddSelected={handleAddRecipes}
      />

      <FlatList contentInsetAdjustmentBehavior="automatic"
        key={largeText ? 'list' : 'grid'}
        data={recipes}
        renderItem={renderItem}
        keyExtractor={(item) => item.id}
        numColumns={largeText ? 1 : 2}
        columnWrapperStyle={largeText ? undefined : styles.gridRow}
        // Inside the list so the count scrolls with the photos instead of sitting under the large title.
        ListHeaderComponent={<>
        <RNView style={styles.header}>
          <Text accessibilityRole="header" style={[styles.collectionTitle, { color: colors.text }]}>{collection.name}</Text>
          <Text style={[styles.countText, { color: colors.textSecondary }]}>
            {recipes !== undefined ? `${recipes.length} recipe${recipes.length !== 1 ? 's' : ''}` : 'Recipes'}
          </Text>
          {(collectionFailed || isError) && (
            <RNView accessibilityRole="alert">
              <Text style={{ color: colors.textSecondary }}>
                {isError && !recipes ? 'Couldn’t load these recipes.' : 'Couldn’t refresh this collection. Your last loaded data is still shown.'}
              </Text>
              <Button title={isFetching || collectionsQuery.isFetching ? 'Trying again…' : 'Try again'}
                disabled={isFetching || collectionsQuery.isFetching}
                onPress={() => { void collectionsQuery.refetch(); void refetch(); }} />
            </RNView>
          )}
          {isLoading && !recipes && !isError && <ActivityIndicator size="large" color={colors.actionText} />}
        </RNView>
        </>}
        ListEmptyComponent={!isLoading && !isError ? ListEmpty : null}
        contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + spacing.xl + pillRoom }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isPullRefreshing}
            onRefresh={onPullRefresh}
            tintColor={colors.tint}
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    paddingTop: 12,
    paddingBottom: 16,
    gap: 8,
  },
  collectionTitle: {
    fontFamily: fontFamily.display,
    fontSize: 34,
    lineHeight: 41,
  },
  countText: {
    fontSize: fontSize.sm,
  },
  listContent: {
    paddingHorizontal: layout.margin,
    paddingBottom: spacing.xxl,
  },
  gridRow: {
    gap: GRID_GAP,
  },
  card: {
    marginBottom: GRID_GAP,
  },
  sheet: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  thumbnail: {
    width: '100%',
    aspectRatio: 1,
  },
  cardBody: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontFamily: fontFamily.semibold,
    lineHeight: 20,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 12,
    marginTop: 2,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaText: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  removeButton: {
    position: 'absolute',
    top: 8,
    right: 8,
  },
  removeCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.18,
    shadowRadius: 3,
    elevation: 2,
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: spacing.xxl,
  },
  emptyTitle: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
    marginTop: spacing.md,
  },
  emptySubtitle: {
    fontSize: fontSize.md,
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
  },
});
