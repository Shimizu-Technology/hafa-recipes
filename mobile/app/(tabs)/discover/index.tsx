import { captureUsageAction } from '@/lib/usageAnalytics';
import { RecipeBrowseHeader } from '@/components/RecipeBrowseHeader';
import { FilterButton, SearchLauncher, SearchRow } from '@/components/chrome/SearchField';
import { Chip, ChipRow } from '@/components/chrome/Chips';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { guestRecipeIntent } from '@/lib/guestRecipeIntent';
import { useAuth } from '@clerk/expo';
import Ionicons from '@/components/Icon';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Keyboard, Modal, RefreshControl, ScrollView, View as RNView, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';

import AllContributorsModal from '@/components/AllContributorsModal';
import FilterBottomSheet, { FilterState, MealTypeFilter, SOURCE_FILTERS, SourceFilter, TimeFilter, cookTimeLabel } from '@/components/FilterBottomSheet';
import { SignInBanner } from '@/components/SignInBanner';
import { Text, useColors, View } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { fontFamily, fontSize, fontWeight, layout, radius, shadows, spacing } from '@/constants/Colors';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { useTabScrollEndPadding } from '@/lib/bottomOverlay';
import { useTabScrollToTop } from '@/lib/tabScrollToTop';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { DiscoverSort, filterRecipesLocally, SearchFilters, useAvailableMealTypes, useCurrentUserIdentity, useDiscoverRecipes, useIsRecipeSaved, usePopularTags, useSaveRecipe, useSearchPublicRecipes, useUnsaveRecipe, } from '@/hooks/useRecipes';
import { formatTagLabel, mergeFilterTags } from '@/lib/recipeDetailPresentation';
import { api } from '@/lib/api';
import { baseDiscoverQueryOptions, canFilterDiscoverLocally, hasServerDiscoverFilters, hideOwnedDiscoverRecipes, resolveDiscoverResults, } from '@/lib/discoverResults';
import { getRecipeSourcePresentation } from '@/lib/recipeSource';
import { RecipeListItem } from '@/types/recipe';
import { haptics } from '@/utils/haptics';

import { AnimatedListItem, useInitialListEntrance } from '@/components/Animated';
import { SkeletonRecipeList } from '@/components/Skeleton';

import { RECIPE_GRID_GAP, RecipeGridCardFrame, } from '@/components/RecipeGridCardFrame';
import { recipeCardAccessibilityLabel } from '@/lib/recipeCardLabel';

const ITEMS_PER_PAGE = 20;

const SURPRISE_MEAL_KINDS = [
  { key: 'breakfast', label: 'Random breakfast', icon: 'sunny-outline' },
  { key: 'lunch', label: 'Random lunch', icon: 'cafe-outline' },
  { key: 'dinner', label: 'Random dinner', icon: 'restaurant-outline' },
  { key: 'snack', label: 'Random snack', icon: 'nutrition-outline' },
  { key: 'dessert', label: 'Random dessert', icon: 'ice-cream-outline' },
] as const;

function getContributorId(value: { contributor_id?: string | null; user_id?: string | null }): string | null {
  return value.contributor_id ?? value.user_id ?? null;
}

// Save/Bookmark button reflects confirmed server state.
export function SaveButton({
  recipeId,
  title,
  initialIsSaved,
  active = true,
  colors,
  isOwner,
}: {
  recipeId: string;
  title: string;
  initialIsSaved?: boolean | null;
  active?: boolean;
  colors: ReturnType<typeof useColors>;
  isOwner: boolean;
}) {
  // New APIs include saved state in the feed response. Keep the one-card query
  // only as a rolling-deploy fallback for an older API response.
  const { isSignedIn } = useAuth();
  const router = useRouter();
  const shouldFetchSavedStatus = active && !!isSignedIn && !isOwner && initialIsSaved == null;
  const { data: savedStatus, isLoading } = useIsRecipeSaved(
    recipeId,
    shouldFetchSavedStatus,
  );
  const saveMutation = useSaveRecipe();
  const unsaveMutation = useUnsaveRecipe();

  // Don't show save button for own recipes
  if (isOwner) return null;

  const isSaved = !!isSignedIn && (initialIsSaved ?? savedStatus?.is_saved ?? false);
  const isPending = saveMutation.isPending || unsaveMutation.isPending;

  const handlePress = () => {
    if (isPending) return;
    if (!isSignedIn) {
      guestRecipeIntent.start(recipeId, 'save');
      router.push('/(auth)/sign-in');
      return;
    }
    if (isSaved) {
      unsaveMutation.mutate(recipeId);
    } else {
      saveMutation.mutate(recipeId);
    }
  };

  if (shouldFetchSavedStatus && isLoading) {
    return (
      <RNView style={styles.saveTarget}><RNView style={styles.saveButton}>
        <ActivityIndicator size="small" color="#FFFFFF" />
      </RNView></RNView>
    );
  }

  return (
    <RNView style={styles.saveTarget}>
    <TouchableOpacity
      style={styles.saveButton}
      onPress={event => { event?.stopPropagation(); handlePress(); }}
      disabled={isPending}
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      accessibilityRole="button"
      accessibilityLabel={isSaved ? `Remove ${title.trim() || 'untitled recipe'} from saved` : `Save ${title.trim() || 'untitled recipe'}`}
      accessibilityState={{ selected: isSaved, disabled: isPending }}
    >
      <RNView>
        <Ionicons
          name={isSaved ? "bookmark" : "bookmark-outline"}
          size={17}
          color="#FFFFFF"
        />
      </RNView>
    </TouchableOpacity>
    </RNView>
  );
}

function GridRecipeCard({
  recipe,
  onPress,
  colors,
  currentUserId,
  imagePriority = 'normal',
  active = true,
}: {
  recipe: RecipeListItem;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
  currentUserId?: string | null;
  imagePriority?: 'normal' | 'high';
  active?: boolean;
}) {
  const isOwner = recipe.is_owner ?? recipe.user_id === currentUserId;
  const showSaveButton = !isOwner;

  return (
    <RecipeGridCardFrame
      title={recipe.title}
      thumbnailUrl={recipe.thumbnail_url}
      onPress={onPress}
      colors={colors}
      accessibilityLabel={recipeCardAccessibilityLabel({
        title: recipe.title,
        totalTime: recipe.total_time,
        sourceLabel: recipe.extractor_display_name ? null : getRecipeSourcePresentation(recipe.source_type).label,
        author: recipe.extractor_display_name,
      })}
      imagePriority={imagePriority}
      imageAdornment={showSaveButton ? <RNView style={styles.gridSaveButtonContainer}><SaveButton active={active} recipeId={recipe.id} title={recipe.title} initialIsSaved={recipe.is_saved} colors={colors} isOwner={isOwner} /></RNView> : null}
      footer={<Text style={{ fontSize: 13, lineHeight: 18, color: colors.textSecondary }} numberOfLines={1}>{/* The time first: a long name after it is cut, never the time. */}{[recipe.total_time, recipe.extractor_display_name || getRecipeSourcePresentation(recipe.source_type).label].filter(Boolean).join(' · ')}</Text>}
    />
  );
}

export function DiscoverScreen({ active = true, initialTag }: { active?: boolean; initialTag?: string } = {}) {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  // What the card's edges and the icon leave for a Surprise choice, so its longest word never splits.
  const surpriseTextWidth = Math.min(width - 2 * spacing.lg, 340) - 128;
  const endPadding = useTabScrollEndPadding(spacing.xl);
  const listRef = useRef<FlatList<RecipeListItem>>(null);
  const tabScroll = useTabScrollToTop('discover', listRef);
  const { userId, isSignedIn } = useAuth();
  const identity = useCurrentUserIdentity(active && Boolean(isSignedIn));
  const [displayCount, setDisplayCount] = useState(ITEMS_PER_PAGE);
  const [showFilterModal, setShowFilterModal] = useState(false);
  const [showAllContributors, setShowAllContributors] = useState(false);
  const [isRandomLoading, setIsRandomLoading] = useState(false);
  const randomRequestPending = useRef(false);
  const [showSurpriseModal, setShowSurpriseModal] = useState(false);
  const [chooseFromLibrary, setChooseFromLibrary] = useState(false);
  const fromLibrary = !!isSignedIn && chooseFromLibrary;

  // User filter state (for "recipes by user" feature)
  const [selectedExtractor, setSelectedExtractor] = useState<{ id: string; name: string } | null>(null);

  // Filter state
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [selectedTags, setSelectedTags] = useState<string[]>(() => initialTag ? [initialTag] : []);
  const [hideMyRecipes, setHideMyRecipes] = useState(false);
  const [sortOrder, setSortOrder] = useState<DiscoverSort>('recent');
  const [mealTypeFilter, setMealTypeFilter] = useState<MealTypeFilter>('all');
  const lastPopulatedBaseSort = useRef<DiscoverSort>(sortOrder);

  const routerRef = useRef(router);
  routerRef.current = router;
  useEffect(() => {
    if (!initialTag) return;
    setSelectedTags([initialTag]);
    setSourceFilter('all');
    setTimeFilter('all');
    setSelectedExtractor(null);
    setMealTypeFilter('all');
    setHideMyRecipes(false);
    setDisplayCount(ITEMS_PER_PAGE);
    routerRef.current.setParams?.({ tag: undefined });
  }, [initialTag]);

  // Pass source filter to server-side queries
  const sourceTypeParam = sourceFilter === 'all' ? undefined : sourceFilter;
  const timeFilterParam = timeFilter === 'all' ? undefined : timeFilter;
  const mealTypeParam = mealTypeFilter === 'all' ? undefined : mealTypeFilter;

  // Check if any filters are active (excluding search)
  const activeFilterCount =
    (sourceFilter !== 'all' ? 1 : 0) +
    (timeFilter !== 'all' ? 1 : 0) +
    (mealTypeFilter !== 'all' ? 1 : 0) +
    selectedTags.length +
    (hideMyRecipes ? 1 : 0) +
    (selectedExtractor ? 1 : 0);

  // Hide-mine is local-only. Keep it out of server-query routing so the base
  // feed stays enabled and can continue paginating while the local view hides
  // the current user's cards.
  const hasServerFilters = hasServerDiscoverFilters({
    query: '',
    sourceFilter,
    timeFilter,
    mealTypeFilter,
    selectedTags,
    hasSelectedExtractor: !!selectedExtractor,
    hideMyRecipes,
  });
  const hasVisibleFilters = hasServerFilters || hideMyRecipes;

  // Discover is a public community library. Guests can browse; sign-in is only
  // required for saving recipes and personalized actions.
  const canBrowseDiscover = active;
  const baseDiscoverQuery = baseDiscoverQueryOptions(
    canBrowseDiscover,
    hasServerFilters,
    sortOrder,
    lastPopulatedBaseSort.current,
  );
  useEffect(() => {
    if (!hasServerFilters) lastPopulatedBaseSort.current = sortOrder;
  }, [hasServerFilters, sortOrder]);

  // Discover recipes with infinite scroll
  const {
    recipes,
    total: recipesTotal,
    isLoading,
    refetch,
    fetchNextPage,
    hasNextPage: hasMoreRecipes,
    isFetchingNextPage,
    isError: isDiscoverError,
  } = useDiscoverRecipes(
    baseDiscoverQuery.sourceType,
    baseDiscoverQuery.enabled,
    baseDiscoverQuery.sort,
    baseDiscoverQuery.mealType,
  );

  // Search/filter results (when filters are active)
  const {
    recipes: searchResults,
    total: searchTotal,
    fetchNextPage: fetchNextSearchResults,
    hasNextPage: hasMoreSearchResults,
    isFetchingNextPage: isFetchingNextSearchResults,
    isFetching: isDiscoverSearchFetching,
    isSuccess: hasResolvedSearchResults,
    isError: isSearchError,
    refetch: refetchSearch,
  } = useSearchPublicRecipes({
    query: '',
    sourceType: sourceTypeParam,
    timeFilter: timeFilterParam,
    tags: selectedTags.length > 0 ? selectedTags : undefined,
    extractorId: selectedExtractor?.id,
    extractorName: selectedExtractor?.name,
    mealType: mealTypeParam,
  }, canBrowseDiscover);

  const { data: popularTags } = usePopularTags('public', canBrowseDiscover);
  const allFilterTags = useMemo(
    () => mergeFilterTags(popularTags, recipes, selectedTags),
    [popularTags, recipes, selectedTags],
  );
  const surpriseKindsQuery = useAvailableMealTypes(
    fromLibrary ? 'library' : 'public',
    sourceTypeParam,
    active && showSurpriseModal,
  );
  const availableSurpriseKinds = useMemo(() => {
    // When the check fails, offer every kind: an empty one says so once it's picked.
    const allowed = surpriseKindsQuery.data;
    return SURPRISE_MEAL_KINDS.filter((kind) => !allowed || allowed.includes(kind.key));
  }, [surpriseKindsQuery.data]);

  // Handle filter apply
  const handleApplyFilters = useCallback((filters: FilterState) => {
    setSourceFilter(filters.sourceFilter);
    setTimeFilter(filters.timeFilter);
    setSelectedTags(filters.selectedTags);
    if (filters.sortOrder) setSortOrder(filters.sortOrder);
    if (filters.hideMyRecipes !== undefined) setHideMyRecipes(filters.hideMyRecipes);
    if (filters.mealTypeFilter) setMealTypeFilter(filters.mealTypeFilter);
    setDisplayCount(ITEMS_PER_PAGE);
  }, []);

  // Build current filter state for optimistic filtering
  const currentFilters: SearchFilters = useMemo(() => ({
    sourceType: sourceTypeParam,
    timeFilter: timeFilterParam,
    tags: selectedTags.length > 0 ? selectedTags : undefined,
    extractorId: selectedExtractor?.id,
    extractorName: selectedExtractor?.name,
    mealType: mealTypeParam,
  }), [sourceTypeParam, timeFilterParam, selectedTags, selectedExtractor, mealTypeParam]);

  // Determine what to display:
  // - For filters represented in cached cards: show accurate local matches
  // - For meal/contributor filters: wait for the authoritative server result
  const canUseLocalFallback = canFilterDiscoverLocally({
    mealType: mealTypeParam,
    extractorId: selectedExtractor?.id,
  });

  const filteredRecipes = useMemo(() => {
    const result = resolveDiscoverResults({
      hasTextSearch: false,
      hasActiveFilters: hasServerFilters,
      hasResolvedSearchResults,
      canUseLocalFallback,
      searchResults,
      localFilteredRecipes: filterRecipesLocally(recipes, currentFilters),
      recipes,
    });

    return hideOwnedDiscoverRecipes(result, hideMyRecipes);
  }, [hasServerFilters, recipes, searchResults, hasResolvedSearchResults, canUseLocalFallback, currentFilters, hideMyRecipes]);

  const displayRecipes = useMemo(
    () => filteredRecipes?.slice(0, displayCount),
    [filteredRecipes, displayCount],
  );
  const canEnterRow = useInitialListEntrance(Boolean(displayRecipes?.length));
  const hasPrimaryLoadError = hasServerFilters ? isSearchError : isDiscoverError;



  // Determine if there's more to load - either from server or locally
  const hasMoreLocal = filteredRecipes && displayCount < filteredRecipes.length;
  const hasMoreServer = hasServerFilters ? hasMoreSearchResults : hasMoreRecipes;
  const hasMore = hasMoreLocal || hasMoreServer;
  const isFetchingMore = isFetchingNextPage || isFetchingNextSearchResults;

  const refreshDiscover = useCallback(async () => {
    setDisplayCount(ITEMS_PER_PAGE);
    if (hasServerFilters) {
      await refetchSearch();
    } else {
      await refetch();
    }
  }, [hasServerFilters, refetch, refetchSearch]);
  const { isPullRefreshing, onPullRefresh } = usePullToRefresh(refreshDiscover);

  const handleLoadMore = () => {
    if (hasMoreLocal) {
      // First, show more of what we already have
      setDisplayCount(prev => prev + ITEMS_PER_PAGE);
    } else if (hasMoreServer) {
      // Then, fetch more from the server
      if (hasServerFilters && hasMoreSearchResults) {
        fetchNextSearchResults();
      } else if (hasMoreRecipes) {
        fetchNextPage();
      }
      // Increase display count after fetch
      setDisplayCount(prev => prev + ITEMS_PER_PAGE);
    }
  };

  // Handle random recipe selection
  const handleRandomRecipe = useCallback(async (selectedMealType?: string) => {
    if (randomRequestPending.current) return;
    randomRequestPending.current = true;
    setShowSurpriseModal(false);
    setIsRandomLoading(true);
    haptics.medium();
    try {
      // Use selected meal type if provided, otherwise use current filter
      const mealType = selectedMealType || mealTypeParam;
      const randomRecipe = fromLibrary
        ? await api.getRandomRecipe(mealType, sourceTypeParam, 'library')
        : await api.getRandomRecipe(mealType, sourceTypeParam);
      captureUsageAction('surprise_recipe_opened');
      router.push(`/recipe/${randomRecipe.id}`);
    } catch (error: any) {
      if (fromLibrary && error?.response?.status === 404) {
        const filtered = Boolean(selectedMealType || mealTypeParam || sourceTypeParam);
        Alert.alert(
          filtered ? 'No matching recipes' : 'Your library is empty',
          filtered
            ? 'Try a different meal type or clear your filters.'
            : 'Add a recipe to get a surprise from your library.',
          [
            { text: 'Close', style: 'cancel' },
            { text: 'Add a recipe', onPress: () => router.push('/add-recipe') },
          ],
        );
      } else {
        Alert.alert(
          'No recipes found',
          error?.response?.data?.detail || 'Try removing some filters and try again.'
        );
      }
    } finally {
      randomRequestPending.current = false;
      setIsRandomLoading(false);
    }
  }, [fromLibrary, mealTypeParam, sourceTypeParam, router]);

  const renderItem = ({ item, index }: { item: RecipeListItem; index: number }) => {
    return (
        <AnimatedListItem index={index} delay={40} enter={canEnterRow()}>
          <GridRecipeCard
            recipe={item} active={active}
            colors={colors}
            onPress={() => {
              haptics.light();
              router.push(`/recipe/${item.id}`);
            }}
            currentUserId={identity.data?.id}
            imagePriority={index < 4 ? 'high' : 'normal'}
          />
        </AnimatedListItem>
    );
  };

  const renderEmpty = () => (
    <RNView style={styles.emptyContainer}>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>
        No recipes found
      </Text>
      <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
        {hasVisibleFilters
          ? 'Try adjusting your filters'
          : 'Be the first to share a recipe with the community!'}
      </Text>
    </RNView>
  );

  const renderError = () => (
    <RNView style={styles.emptyContainer}>
      <RNView style={[styles.emptyIconContainer, { backgroundColor: colors.error + '12' }]}>
        <Ionicons name="cloud-offline-outline" size={46} color={colors.error} />
      </RNView>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>
        Couldn’t load recipes
      </Text>
      <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
        The community library is unavailable right now. Check the API connection and try again.
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        style={[styles.retryButton, { backgroundColor: colors.tint }]}
        onPress={refreshDiscover}
        activeOpacity={0.8}
      >
        <Ionicons name="refresh" size={17} color={colors.onTint} />
        <Text style={[styles.retryButtonText, { color: colors.onTint }]}>Try again</Text>
      </TouchableOpacity>
    </RNView>
  );

  const renderFooter = () => {
    if (!hasMore) return null;

    const remaining = hasMoreLocal && filteredRecipes
      ? filteredRecipes.length - displayCount
      : (hasMoreServer ? '...' : 0);

    return (
      <RNView style={styles.footerContainer}>
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.loadMoreButton, { borderColor: colors.border }]}
          accessibilityLabel="Load more"
          accessibilityState={{ busy: isFetchingMore, disabled: isFetchingMore }}
          onPress={handleLoadMore}
          activeOpacity={0.7}
          disabled={isFetchingMore}
        >
          {isFetchingMore ? (
            <ActivityIndicator size="small" color={colors.actionText} />
          ) : (
            <>
              <Text style={[styles.loadMoreText, { color: colors.text }]}>
                Load more
              </Text>
              <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
            </>
          )}
        </TouchableOpacity>
      </RNView>
    );
  };

  // Search, filter and tools stay usable while the first page loads.
  const openSurprise = () => {
    if (randomRequestPending.current) return;
    setChooseFromLibrary(false);
    setShowSurpriseModal(true);
  };

  const discoverTools = <>
    <SearchRow>
      <SearchLauncher />
      <FilterButton count={activeFilterCount} onPress={() => setShowFilterModal(true)} />
    </SearchRow>
    <ChipRow wrap accessibilityLabel="Discover tools">
      <Chip label="Under 30 min" icon="flash-outline" selected={timeFilter === 'quick'} onPress={() => setTimeFilter(current => current === 'quick' ? 'all' : 'quick')} accessibilityLabel="Under 30 minutes filter" />
      <Chip label="Surprise me" icon="shuffle-outline" onPress={openSurprise} />
      <Chip label="Top contributors" icon="people-outline" onPress={() => setShowAllContributors(true)} />
      <Chip label="What can I make?" onPress={() => router.push('/ingredient-search')} accessibilityLabel="What can I make, search by ingredient" />
    </ChipRow>
  </>;

  // The chip in the row above already says this one, and turns it off.
  const onlyQuick = timeFilter === 'quick' && !selectedExtractor && sourceFilter === 'all' && selectedTags.length === 0 && mealTypeFilter === 'all' && !hideMyRecipes;
  const hasOtherFilters = !onlyQuick && (sourceFilter !== 'all' || timeFilter !== 'all' || selectedTags.length > 0 || mealTypeFilter !== 'all' || hideMyRecipes);

  return (
    // No touchable around the page: it would stop a drag that starts between two cards (see TapOutside).
    // Not collapsable: iOS only shrinks the large title for a list inside this view, not beside it.
    <View style={styles.container} collapsable={false}>
      {/* Filter Bottom Sheet */}
      <FilterBottomSheet
        visible={active && showFilterModal}
        onClose={() => setShowFilterModal(false)}
        onApply={handleApplyFilters}
        initialFilters={{ sourceFilter, timeFilter, selectedTags, sortOrder, hideMyRecipes, mealTypeFilter }}
        popularTags={allFilterTags}
        showSortOption
        showHideMyRecipes={!!isSignedIn}
        showMealTypeFilter
      />

      {/* Surprise Me Modal */}
      <Modal
        visible={active && showSurpriseModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSurpriseModal(false)}
      >
        <RNView style={[styles.surpriseModalOverlay, { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.lg }]}>
          <TapOutside onPress={() => setShowSurpriseModal(false)} />
          <RNView style={[styles.surpriseModalContent, { backgroundColor: colors.card }]}>
            <RNView style={styles.surpriseModalHeader}>
              <Ionicons name="shuffle" size={24} color={colors.warning} />
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.surpriseModalTitle, { color: colors.text }]}>
                Surprise me with…
              </Text>
            </RNView>

            {showSurpriseModal && isSignedIn && (
              <RNView style={styles.surprisePools} accessibilityLabel="Recipe source">
                <Chip label="Discover" selected={!fromLibrary} onPress={() => setChooseFromLibrary(false)} />
                <Chip label="From my recipes" selected={fromLibrary} onPress={() => setChooseFromLibrary(true)} />
              </RNView>
            )}

            <ScrollView contentContainerStyle={styles.surpriseModalOptions}>
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.surpriseOption, { backgroundColor: colors.warning + '15' }]}
                onPress={() => handleRandomRecipe(undefined)}
              >
                <Ionicons name="shuffle" size={24} color={colors.warning} style={styles.surpriseOptionIcon} />
                <Text fitWidth={surpriseTextWidth} style={[styles.surpriseOptionText, { color: colors.text }]}>
                  Anything! (fully random)
                </Text>
              </TouchableOpacity>

              {surpriseKindsQuery.isLoading ? (
                <ActivityIndicator accessibilityLabel="Checking available recipe types" color={colors.actionText} style={{ marginVertical: spacing.md }} />
              ) : availableSurpriseKinds.length > 0 && (
                <>
                  <RNView style={[styles.surpriseDivider, { backgroundColor: colors.border }]} />
                  {availableSurpriseKinds.map((kind) => (
                    <TouchableOpacity
                      key={kind.key}
                      accessibilityRole="button"
                      style={[styles.surpriseOption, { backgroundColor: colors.backgroundSecondary }]}
                      onPress={() => handleRandomRecipe(kind.key)}
                    >
                      <Ionicons name={kind.icon} size={24} color={colors.actionText} style={styles.surpriseOptionIcon} />
                      <Text fitWidth={surpriseTextWidth} style={[styles.surpriseOptionText, { color: colors.text }]}>
                        {kind.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </>
              )}
            </ScrollView>

            <TouchableOpacity
              accessibilityRole="button"
              style={[styles.surpriseCancelButton, { borderColor: colors.border }]}
              onPress={() => setShowSurpriseModal(false)}
            >
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.surpriseCancelText, { color: colors.textMuted }]}>
                Cancel
              </Text>
            </TouchableOpacity>
          </RNView>
        </RNView>
      </Modal>

      <RecipeBrowseHeader actions={[]} />
      {isRandomLoading && <ActivityIndicator accessibilityLabel="Finding a recipe" color={colors.tint} style={{ marginVertical: 12 }} />}
      {(isLoading || (hasServerFilters && isDiscoverSearchFetching)) && !displayRecipes?.length ? (
        // A scroll view, so iOS insets the tools and skeleton below the large-title bar instead of behind it.
        <ScrollView nativeID="discover-loading" contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
          <RNView style={[styles.listContent, { paddingBottom: 0 }]}>{discoverTools}</RNView>
          <SkeletonRecipeList count={6} layout="grid" />
        </ScrollView>
      ) : (
        <FlatList
          ref={listRef}
          {...tabScroll}
          contentInsetAdjustmentBehavior="automatic"
          key={!largeText ? 'grid' : 'list'} // Force re-render when changing layout
          data={displayRecipes}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          numColumns={!largeText ? 2 : 1}
          columnWrapperStyle={!largeText ? styles.gridRow : undefined}
          ListHeaderComponent={<>
            {discoverTools}
            {!isSignedIn && <SignInBanner message="Sign in to save recipes" />}
            {(selectedExtractor || hasOtherFilters) && <RNView style={styles.activeFiltersRow}>
              {selectedExtractor && <RNView style={[styles.activeFilterChip, { backgroundColor: colors.ink, borderColor: colors.ink }]}>
                <Ionicons name="person-outline" size={16} color={colors.onInk} />
                <Text style={[styles.activeFilterChipText, { color: colors.onInk }]}>{selectedExtractor.name}</Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${selectedExtractor.name} filter`}
                  onPress={() => setSelectedExtractor(null)}
                  style={styles.activeFilterClear}
                >
                  <Ionicons name="close" size={18} color={colors.onInk} />
                </TouchableOpacity>
              </RNView>}
              {hasOtherFilters && <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear Discover filters" onPress={() => { setSourceFilter('all'); setTimeFilter('all'); setSelectedTags([]); setMealTypeFilter('all'); setHideMyRecipes(false); setSortOrder('recent'); }} style={[styles.activeFilterChip, styles.activeFilterButton, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
                <Text style={[styles.activeFilterChipText, { color: colors.text }]}>{[sourceFilter !== 'all' && SOURCE_FILTERS.find(filter => filter.key === sourceFilter)?.label, timeFilter !== 'all' && cookTimeLabel(timeFilter), ...selectedTags.map(formatTagLabel), mealTypeFilter !== 'all' && mealTypeFilter, hideMyRecipes && 'Mine hidden'].filter(Boolean).join(' · ')} ×</Text>
              </TouchableOpacity>}
            </RNView>}
            {Boolean(displayRecipes?.length) && <Text style={{ fontFamily: fontFamily.displaySemibold, fontWeight: '600', fontSize: 20, lineHeight: 25, marginBottom: 12 }}>{onlyQuick ? 'Under 30 min' : hasVisibleFilters ? 'Matching recipes' : 'All recipes'}</Text>}
          </>}
          ListEmptyComponent={hasPrimaryLoadError ? renderError() : renderEmpty()}
          ListFooterComponent={renderFooter()}
          contentContainerStyle={[
            styles.listContent,
            {
              paddingBottom: endPadding,
            },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={event => { tabScroll.onScrollBeginDrag(event); Keyboard.dismiss(); }}
          refreshControl={
            <RefreshControl
              refreshing={isPullRefreshing}
              onRefresh={onPullRefresh}
              tintColor={colors.tint}
            />
          }
        />
      )}

      {/* All Contributors Modal */}
      <AllContributorsModal
        visible={active && showAllContributors}
        onClose={() => setShowAllContributors(false)}
        onSelectContributor={(contributor) => {
          setSelectedExtractor({ id: getContributorId(contributor)!, name: contributor.display_name });
          setDisplayCount(ITEMS_PER_PAGE);
        }}
        selectedContributorId={selectedExtractor?.id}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  listContent: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingHorizontal: layout.margin,
    paddingTop: layout.underHeader,
    paddingBottom: spacing.xxl,
  },
  // Grid view styles
  gridRow: {
    justifyContent: 'space-between',
    gap: RECIPE_GRID_GAP,
  },
  gridSaveButtonContainer: { position: 'absolute', top: 1, right: 1 },
  saveTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  saveButton: { width: 30, height: 30, borderRadius: 15, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  emptyIconContainer: {
    width: 100,
    height: 100,
    borderRadius: 50,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  emptyTitle: {
    fontSize: fontSize.xl,
    fontFamily: fontFamily.semibold, fontWeight: '600',
    marginBottom: spacing.sm,
  },
  emptySubtitle: {
    fontSize: fontSize.md,
    textAlign: 'center',
  },
  retryButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.full,
  },
  retryButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  footerContainer: {
    paddingVertical: spacing.md,
  },
  loadMoreButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  loadMoreText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  // Surprise Me Modal
  surpriseModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    // From the top: a shorter or longer list of kinds leaves “From my recipes” under the finger (UI-07).
    justifyContent: 'flex-start',
    alignItems: 'center',
    padding: spacing.lg,
  },
  surpriseModalContent: {
    width: '100%',
    maxWidth: 340,
    maxHeight: '100%',
    borderRadius: radius.xl,
    padding: spacing.lg,
    ...shadows.strong,
  },
  surpriseModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  surpriseModalTitle: {
    flexShrink: 1,
    fontSize: fontSize.lg,
    fontFamily: fontFamily.semibold, fontWeight: '600',
  },
  surprisePools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  surpriseModalOptions: {
    gap: spacing.xs,
  },
  surpriseOption: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.lg,
    gap: spacing.md,
  },
  surpriseOptionIcon: {
    width: 32,
    textAlign: 'center',
  },
  surpriseOptionText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    flex: 1,
  },
  surpriseDivider: {
    height: 1,
    marginVertical: spacing.xs,
  },
  surpriseCancelButton: {
    marginTop: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    alignItems: 'center',
  },
  surpriseCancelText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  activeFiltersRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: 12,
  },
  activeFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    maxWidth: '100%',
    borderRadius: 10,
    borderWidth: 1,
    paddingLeft: 12,
    gap: 6,
  },
  activeFilterButton: {
    paddingRight: 12,
  },
  activeFilterChipText: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
  },
  activeFilterClear: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/** Pause background browsing and retire local UI when the stable owner changes. */
export default function DiscoverRoute() {
  const focused = useIsFocused();
  const generation = useRecipeOwnerGeneration();
  const { tag } = useLocalSearchParams<{ tag?: string | string[] }>();
  const initialTag = (Array.isArray(tag) ? tag[0] : tag)?.trim() || undefined;
  return <DiscoverScreen key={generation} active={focused} initialTag={initialTag} />;
}
