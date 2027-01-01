import { PINNED_TEXT_SCALE } from '@/lib/largeText';
/**
 * Recipe Picker Modal
 *
 * A modal for selecting a recipe from the user's recipes, saved recipes, or discover.
 * Used in meal planning to add a recipe to a meal slot.
 * Includes quick filters for cook time and tags.
 */

import { useState, useCallback, useEffect } from 'react';
import {
  StyleSheet,
  Modal,
  FlatList,
  TouchableOpacity,
  View as RNView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSheetTop } from '@/hooks/useSheetTop';
import Ionicons from '@/components/Icon';

import { Button, LIST_HEADER_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { Chip, ChipRow } from '@/components/chrome/Chips';
import { FilterButton, SearchField, SearchRow } from '@/components/chrome/SearchField';
import { formatTagLabel } from '@/lib/recipeDetailPresentation';
import { usePlannerRecipeSearch, usePopularTags } from '@/hooks/useRecipes';
import { RecipeListItem } from '@/types/recipe';
import { spacing, fontSize, fontWeight, radius, layout } from '@/constants/Colors';
import { lightHaptic } from '@/utils/haptics';
import { RecipeTrustBadge } from '@/components/RecipeTrustBadge';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';

type TabType = 'all' | 'mine' | 'saved' | 'discover';

interface RecipePickerModalProps {
  visible: boolean;
  onClose: () => void;
  onSelect?: (recipe: RecipeListItem) => void;
  onAddSelected?: (recipes: RecipeListItem[]) => Promise<void> | void;
  scopes?: readonly TabType[];
  alreadyAddedIds?: ReadonlySet<string>;
  title?: string;
}

type RecipePickerRowProps = {
  item: RecipeListItem;
  colors: ReturnType<typeof useColors>;
  onPress: () => void;
  selected?: boolean;
  alreadyAdded?: boolean;
};

// Time filter options
const TIME_FILTERS = [
  { label: 'All', value: null },
  { label: 'Under 30 min', value: 'quick' },
  { label: '30–60 min', value: 'medium' },
  { label: 'Over 60 min', value: 'long' },
];

/** Render one selectable recipe in the planner picker. */
export function RecipePickerRow({ item, colors, onPress, selected, alreadyAdded }: RecipePickerRowProps) {
  const multi = selected !== undefined;
  const { width, fontScale } = useWindowDimensions();
  const details = [item.total_time, item.servings && `Serves ${item.servings}`, alreadyAdded && 'Already added'].filter(Boolean).join(' · ');
  return (
    <TouchableOpacity
      accessibilityRole={multi ? 'checkbox' : 'button'}
      accessibilityState={multi ? { checked: Boolean(selected || alreadyAdded), disabled: Boolean(alreadyAdded) } : undefined}
      style={[
        styles.recipeItem,
        {
          backgroundColor: selected ? colors.tint + '14' : colors.card,
          borderColor: selected ? colors.tint : colors.cardBorder,
          opacity: alreadyAdded ? 0.65 : 1,
        },
      ]}
      onPress={onPress}
      disabled={Boolean(alreadyAdded)}
      activeOpacity={0.7}
    >
      <RecipeThumbnail
        uri={item.thumbnail_url}
        style={styles.thumbnail}
        accessibilityLabel={`${item.title} photo`}
        placeholderIconSize={24}
      />
      <RNView style={styles.recipeInfo}>
        <Text fitWidth={width - 168} style={[styles.recipeTitle, { color: colors.text }]} numberOfLines={fontScale >= 1.6 ? 5 : 2}>
          {item.title}
        </Text>
        <RecipeTrustBadge reviewState={item.review_state} />
        {details !== '' && <Text style={[styles.metaText, { color: colors.textMuted }]}>{details}</Text>}
      </RNView>
      {alreadyAdded ? (
        <Ionicons name="checkmark-circle" size={22} color={colors.textMuted} />
      ) : multi ? (
        <Ionicons
          name={selected ? 'checkbox' : 'square-outline'}
          size={22}
          color={selected ? colors.tint : colors.textMuted}
        />
      ) : (
        <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
      )}
    </TouchableOpacity>
  );
}

const ALL_SCOPES: readonly TabType[] = ['all', 'mine', 'saved', 'discover'];
const SCOPE_LABELS: Record<TabType, string> = {
  all: 'All library',
  mine: 'Mine',
  saved: 'Saved',
  discover: 'Discover',
};

export default function RecipePickerModal({
  visible,
  onClose,
  onSelect,
  onAddSelected,
  scopes = ALL_SCOPES,
  alreadyAddedIds,
  title = 'Select Recipe',
}: RecipePickerModalProps) {
  const insets = useSafeAreaInsets();
  const sheetTop = useSheetTop();
  const colors = useColors();
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<TabType>(scopes[0] ?? 'all');
  const [timeFilter, setTimeFilter] = useState<string | null>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [selectedById, setSelectedById] = useState<Map<string, RecipeListItem>>(() => new Map());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMultiSelect = Boolean(onAddSelected);

  useEffect(() => {
    if (!visible) {
      setSelectedById(new Map());
      setIsSubmitting(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!scopes.includes(activeTab)) setActiveTab(scopes[0] ?? 'all');
  }, [scopes, activeTab]);

  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const results = usePlannerRecipeSearch(activeTab, {
    query: debouncedSearch, timeFilter: timeFilter ?? undefined, tags: selectedTags,
  }, visible);
  const filteredRecipes = results.data?.pages.flatMap(page => page.items) ?? [];
  const { data: popularTags } = usePopularTags(activeTab === 'discover' ? 'public' : 'user');

  const handleSelect = useCallback(
    (recipe: RecipeListItem) => {
      lightHaptic();
      if (isMultiSelect) {
        if (alreadyAddedIds?.has(recipe.id)) return;
        setSelectedById((prev) => {
          const next = new Map(prev);
          if (next.has(recipe.id)) next.delete(recipe.id);
          else next.set(recipe.id, recipe);
          return next;
        });
        return;
      }
      onSelect?.(recipe);
    },
    [alreadyAddedIds, isMultiSelect, onSelect]
  );

  const handleConfirmSelected = useCallback(async () => {
    if (!onAddSelected || selectedById.size === 0 || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onAddSelected([...selectedById.values()]);
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, onAddSelected, selectedById]);

  const toggleTag = useCallback((tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  }, []);

  const clearFilters = useCallback(() => {
    setTimeFilter(null);
    setSelectedTags([]);
  }, []);

  const activeFilterCount = (timeFilter === null ? 0 : 1) + selectedTags.length;
  const hasActiveFilters = activeFilterCount > 0;

  const renderRecipe = useCallback(
    ({ item }: { item: RecipeListItem }) => (
      <RecipePickerRow
        item={item}
        colors={colors}
        onPress={() => handleSelect(item)}
        selected={isMultiSelect ? selectedById.has(item.id) : undefined}
        alreadyAdded={alreadyAddedIds?.has(item.id)}
      />
    ),
    [alreadyAddedIds, colors, handleSelect, isMultiSelect, selectedById]
  );

  const isLoading = results.isLoading;
  const isFetchingMore = results.isFetchingNextPage;
  const handleEndReached = () => {
    if (results.hasNextPage && !results.isFetchingNextPage && !results.isError) void results.fetchNextPage();
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={[styles.container, { backgroundColor: colors.background }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Header */}
        <RNView
          style={[
            styles.header,
            { borderBottomColor: colors.border, paddingTop: sheetTop || spacing.md },
          ]}
        >
          <RNView style={styles.headerRow}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={PINNED_TEXT_SCALE} numberOfLines={3} style={[styles.title, { color: colors.text }]}>{title}</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Close recipe picker">
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
          </RNView>

          <SearchRow>
            <SearchField value={search} onChangeText={setSearch} placeholder="Search recipes" accessibilityLabel="Search recipes in selected scope" />
            <FilterButton count={activeFilterCount} expanded={showFilters} onPress={() => setShowFilters(!showFilters)} />
          </SearchRow>

          {showFilters && (
            <RNView>
              <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.filterLabel, { color: colors.textSecondary }]}>Cook time</Text>
              <ChipRow accessibilityLabel="Cook time">
                {TIME_FILTERS.map((filter) => <Chip key={filter.label} label={filter.label} selected={timeFilter === filter.value}
                  onPress={() => setTimeFilter(timeFilter === filter.value ? null : filter.value)} />)}
              </ChipRow>
              {popularTags && popularTags.length > 0 && <>
                <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.filterLabel, { color: colors.textSecondary }]}>Tags</Text>
                <ChipRow accessibilityLabel="Tags">
                  {popularTags.map(({ tag }) => <Chip key={tag} label={formatTagLabel(tag)} selected={selectedTags.includes(tag)} onPress={() => toggleTag(tag)} />)}
                </ChipRow>
              </>}
              {activeFilterCount > 0 && <TouchableOpacity accessibilityRole="button" style={styles.clearFilters} onPress={clearFilters}>
                <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.clearFiltersText, { color: colors.actionText }]}>Clear filters</Text>
              </TouchableOpacity>}
              <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.filterLabel, { color: colors.textSecondary }]}>From</Text>
            </RNView>
          )}

          <RNView accessibilityRole="radiogroup">
            <ChipRow>
              {scopes.map((scope) => <Chip key={scope} label={SCOPE_LABELS[scope]} selected={activeTab === scope} accessibilityRole="radio"
                accessibilityLabel={scope === 'mine' ? 'Mine, my recipes' : `${SCOPE_LABELS[scope]} recipes`} onPress={() => setActiveTab(scope)} />)}
            </ChipRow>
          </RNView>
        </RNView>

        {results.isError && <RNView style={{ padding: layout.margin }}>
          <Text style={{ color: colors.text }}>Couldn’t load {activeTab === 'all' ? 'your library' : activeTab === 'mine' ? 'your' : activeTab} recipes. {filteredRecipes.length > 0 ? 'Showing loaded recipes.' : ''}</Text>
          <TouchableOpacity style={styles.retry} accessibilityRole="button" accessibilityLabel="Retry recipe search"
            disabled={results.isFetching} onPress={() => results.isFetchNextPageError ? results.fetchNextPage() : results.refetch()}>
            <Text style={{ color: colors.actionText }}>{results.isFetching ? 'Retrying…' : 'Retry'}</Text>
          </TouchableOpacity>
        </RNView>}
        {/* Recipe List */}
        {isLoading ? (
          <RNView style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.actionText} />
          </RNView>
        ) : (
          <FlatList
            data={filteredRecipes}
            renderItem={renderRecipe}
            keyExtractor={(item) => item.id}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: insets.bottom + spacing.lg },
            ]}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={
              <RNView style={styles.emptyContainer}>
                <Ionicons name="restaurant-outline" size={48} color={colors.textMuted} />
                <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                  {results.isError ? 'Recipes are unavailable' : search || hasActiveFilters ? 'No recipes match' : 'No recipes here yet'}
                </Text>
                {hasActiveFilters && (
                  <TouchableOpacity accessibilityRole="button" style={styles.clearFiltersButton} onPress={clearFilters}>
                    <Text style={[styles.clearFiltersButtonText, { color: colors.actionText }]}>
                      Clear filters
                    </Text>
                  </TouchableOpacity>
                )}
              </RNView>
            }
            onEndReached={handleEndReached}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              isFetchingMore ? (
                <ActivityIndicator style={styles.footerLoader} color={colors.actionText} />
              ) : null
            }
          />
        )}
        {isMultiSelect && (
          <RNView style={[styles.multiFooter, { borderTopColor: colors.border, backgroundColor: colors.background, paddingBottom: insets.bottom + spacing.md }]}>
            <Button
              pinned
              title={isSubmitting
                ? 'Adding…'
                : selectedById.size > 0
                  ? `Add ${selectedById.size} ${selectedById.size === 1 ? 'recipe' : 'recipes'}`
                  : 'Add recipes'}
              onPress={handleConfirmSelected}
              disabled={selectedById.size === 0 || isSubmitting}
              loading={isSubmitting}
            />
          </RNView>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    borderBottomWidth: 1,
    paddingHorizontal: layout.margin,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  title: {
    flex: 1,
    // Level with the 44 pt close button beside its first line.
    paddingTop: 8,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  retry: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  closeButton: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -10,
  },
  filterLabel: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.sm,
  },
  clearFilters: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    marginTop: -spacing.sm,
  },
  clearFiltersText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: {
    padding: layout.margin,
  },
  recipeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  thumbnail: {
    width: 56,
    height: 56,
    borderRadius: radius.sm,
  },
  recipeInfo: {
    flex: 1,
    marginLeft: spacing.md,
    marginRight: spacing.sm,
  },
  recipeTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    marginBottom: 4,
  },
  metaText: {
    fontSize: fontSize.xs,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl * 2,
  },
  emptyText: {
    marginTop: spacing.md,
    fontSize: fontSize.md,
    textAlign: 'center',
  },
  clearFiltersButton: {
    marginTop: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  clearFiltersButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  footerLoader: {
    paddingVertical: spacing.lg,
  },
  multiFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: layout.margin,
    paddingTop: spacing.md,
  },
});
