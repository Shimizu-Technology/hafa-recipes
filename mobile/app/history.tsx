import { LibraryStatus } from '@/components/LibraryStatus';
import { RecipeBrowseHeader } from '@/components/RecipeBrowseHeader';
import { FilterButton, SearchField, SearchRow } from '@/components/chrome/SearchField';
import { SegmentedControl } from '@/components/chrome/SegmentedControl';
import { CollectionGrid } from '@/components/CollectionGrid';
import CreateCollectionModal from '@/components/CreateCollectionModal';
import { useCollections } from '@/hooks/useCollections';
import Ionicons from '@/components/Icon';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, RefreshControl, ScrollView, View as RNView, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';

import { AnimatedListItem, ScalePressable, useInitialListEntrance } from '@/components/Animated';
import BulkAddToCollectionModal from '@/components/BulkAddToCollectionModal';
import FilterBottomSheet, { FilterState, OwnershipFilter, SourceFilter, TimeFilter } from '@/components/FilterBottomSheet';
import { RECIPE_GRID_GAP, RecipeGridCardFrame, } from '@/components/RecipeGridCardFrame';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import { SignInBanner } from '@/components/SignInBanner';
import { SkeletonRecipeList } from '@/components/Skeleton';
import { Button, Text, TextScaleContext, useColors, View } from '@/components/Themed';
import { EmptyState } from '@/components/EmptyState';
import { fontFamily, fontSize, fontWeight, layout, radius, spacing } from '@/constants/Colors';
import { useCurrentUserIdentity, filterRecipesLocally, SearchFilters, usePopularTags, useRecipes, useSavedRecipes, useSearchRecipes, } from '@/hooks/useRecipes';
import { getRecipeSourcePresentation } from '@/lib/recipeSource';
import { RecipeListItem } from '@/types/recipe';
import { haptics } from '@/utils/haptics';

import { useDebouncedSearchQuery } from '@/hooks/useDebouncedSearchQuery';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useViewPreference } from '@/hooks/useViewPreference';
import { canRetainRecipeOnError, formatTagLabel, mergeFilterTags } from '@/lib/recipeDetailPresentation';
import { recipeCardAccessibilityLabel } from '@/lib/recipeCardLabel';
import { useAuth } from '@clerk/expo';
import { useTabScrollEndPadding } from '@/lib/bottomOverlay';
import { useAskPillScroll } from '@/lib/askPill';
import { useTabScrollToTop } from '@/lib/tabScrollToTop';
import { useLibraryOffline } from '@/hooks/useLibraryOffline';
import { Chip } from '@/components/chrome/Chips';

const SOURCE_LABELS: Record<Exclude<SourceFilter, 'all'>, string> = { tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', website: 'Website', manual: 'Written in Håfa' };

const ITEMS_PER_PAGE = 20;

/** Render a library recipe as a compact horizontal list row: small photo, title, and time. */
export function RecipeCard({
  recipe,
  onPress,
  colors,
  isSavedRecipe,
  selected,
  opensOffline,
}: {
  recipe: RecipeListItem;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
  isSavedRecipe?: boolean;
  /** Set only in selection mode so VoiceOver announces the selection. */
  selected?: boolean;
  opensOffline?: boolean;
}) {
  const { label: sourceLabel } = getRecipeSourcePresentation(recipe.source_type);
  // At the largest text two lines hold two words, and "Cooked…" doesn't say which recipe it is.
  const { width, fontScale } = useWindowDimensions();
  const titleLines = fontScale >= 1.6 ? 5 : 2;

  return (
    <ScalePressable
      style={[styles.listRow, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={recipeCardAccessibilityLabel({
        title: recipe.title,
        reviewState: recipe.review_state,
        totalTime: recipe.total_time,
        sourceLabel,
        saved: isSavedRecipe,
        opensOffline,
      })}
      accessibilityState={selected === undefined ? undefined : { selected }}
    >
      <RecipeThumbnail
        uri={recipe.thumbnail_url}
        style={[styles.listThumbnail, { backgroundColor: colors.surface2 }]}
        accessibilityLabel={`${recipe.title} photo`}
        placeholderIconSize={24}
      />
      <RNView style={styles.listRowBody}>
        <Text fitWidth={width - layout.margin * 2 - 24 - 64 - 12} style={[styles.listRowTitle, { color: colors.text }]} numberOfLines={titleLines}>
          {recipe.title}
        </Text>
        {opensOffline ? (
          <RNView style={styles.offlineFooter}>
            <Ionicons name="arrow-down-circle" size={16} color={colors.actionText} />
            <Text style={[styles.cardFooter, { color: colors.text }]} numberOfLines={2}>Opens offline</Text>
          </RNView>
        ) : recipe.total_time ? (
          <Text style={[styles.cardFooter, { color: colors.textSecondary }]} numberOfLines={1}>{recipe.total_time}</Text>
        ) : null}
      </RNView>
    </ScalePressable>
  );
}

/** Render a library recipe with the same grid structure used in Discover. */
export function GridRecipeCard({
  recipe,
  onPress,
  colors,
  isSavedRecipe,
  selected, fullWidth, opensOffline,
}: {
  recipe: RecipeListItem;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
  isSavedRecipe?: boolean;
  /** Set only in selection mode so VoiceOver announces the selection. */
  selected?: boolean;
  fullWidth?: boolean;
  /** Set only while there is no connection. */
  opensOffline?: boolean;
}) {
  const { label: sourceLabel } = getRecipeSourcePresentation(recipe.source_type);

  return (
    <RecipeGridCardFrame
      title={recipe.title}
      thumbnailUrl={recipe.thumbnail_url}
      onPress={onPress}
      colors={colors}
      accessibilityLabel={recipeCardAccessibilityLabel({
        title: recipe.title,
        reviewState: recipe.review_state,
        totalTime: recipe.total_time,
        sourceLabel,
        saved: isSavedRecipe,
        opensOffline,
      })}
      selected={selected}
      fullWidth={fullWidth}
      footer={opensOffline
        ? <RNView style={styles.offlineFooter}>
          <Ionicons name="arrow-down-circle" size={16} color={colors.actionText} />
          <Text style={[styles.cardFooter, { color: colors.text }]} numberOfLines={2}>Opens offline</Text>
        </RNView>
        : recipe.total_time ? <Text style={[styles.cardFooter, { color: colors.textSecondary }]} numberOfLines={1}>{recipe.total_time}</Text> : null}
    />
  );
}

export function HistoryScreen({ active = true, initialTag }: { active?: boolean; initialTag?: string } = {}) {
  const router = useRouter();
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  const appScale = useContext(TextScaleContext);
  const largeText = fontScale >= 1.3;
  const endPadding = useTabScrollEndPadding(spacing.xl, { askPill: true });
  const onAskPillScroll = useAskPillScroll();
  const listRef = useRef<FlatList<RecipeListItem>>(null);
  const collectionsRef = useRef<ScrollView>(null);
  const { isSignedIn } = useAuth();
  // Recipes and Collections are siblings in one Library; Collections loads only when shown.
  const [segment, setSegment] = useState<'recipes' | 'collections'>('recipes');
  const tabScroll = useTabScrollToTop('recipes', segment === 'collections' ? collectionsRef : listRef);
  const [showCreateCollection, setShowCreateCollection] = useState(false);
  const collections = useCollections(active && Boolean(isSignedIn) && segment === 'collections');
  const [searchQuery, setSearchQuery] = useState('');
  // Local filtering follows every keystroke; the server search uses the debounced value.
  const debouncedSearchQuery = useDebouncedSearchQuery(searchQuery);
  const isServerSearchCurrent = debouncedSearchQuery === searchQuery;
  const [needsCheckOnly, setNeedsCheckOnly] = useState(false);
  const [displayCount, setDisplayCount] = useState(ITEMS_PER_PAGE);
  const [showFilterModal, setShowFilterModal] = useState(false);

  // Selection mode for bulk operations
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedRecipeIds, setSelectedRecipeIds] = useState<Set<string>>(new Set());
  const [showBulkAddModal, setShowBulkAddModal] = useState(false);

  // View preference (grid or list)
  const { viewMode, toggleViewMode, isGrid } = useViewPreference();

  // Filter state
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [selectedTags, setSelectedTags] = useState<string[]>(() => initialTag ? [initialTag] : []);
  const [ownershipFilter, setOwnershipFilter] = useState<OwnershipFilter>('all'); // all, own, or saved only

  const routerRef = useRef(router);
  routerRef.current = router;
  useEffect(() => {
    if (!initialTag) return;
    setSegment('recipes');
    setNeedsCheckOnly(false);
    setSearchQuery('');
    setSourceFilter('all');
    setTimeFilter('all');
    setOwnershipFilter('all');
    setSelectedTags([initialTag]);
    setDisplayCount(ITEMS_PER_PAGE);
    routerRef.current.setParams?.({ tag: undefined });
  }, [initialTag]);



  // Pass source filter to server-side queries
  const sourceTypeParam = sourceFilter === 'all' ? undefined : sourceFilter;
  const timeFilterParam = timeFilter === 'all' ? undefined : timeFilter;

  // Check if any filters are active (excluding search)
  const activeFilterCount =
    (sourceFilter !== 'all' ? 1 : 0) +
    (timeFilter !== 'all' ? 1 : 0) +
    selectedTags.length +
    (ownershipFilter !== 'all' ? 1 : 0); // Count ownership filter if not "all"

  // Derived booleans for ownership filter
  const showSavedRecipes = ownershipFilter === 'all' || ownershipFilter === 'saved';
  const showOwnRecipes = ownershipFilter === 'all' || ownershipFilter === 'own';

  // Check if search or filters are active
  const hasActiveFilters = searchQuery.length > 0 || sourceFilter !== 'all' || timeFilter !== 'all' || selectedTags.length > 0;

  // Only fetch when authenticated
  const isAuthenticated = active && !!isSignedIn;

  // Own recipes with infinite scroll
  const {
    recipes,
    isLoading: isLoadingRecipes,
    isError: isRecipesError,
    isSuccess: recipesLoaded,
    error: recipesError,
    refetch: refetchRecipes,
    fetchNextPage: fetchNextRecipes,
    hasNextPage: hasMoreRecipes,
    isFetchingNextPage: isFetchingNextRecipes,
    isFetching: isFetchingRecipes,
  } = useRecipes(sourceTypeParam, isAuthenticated);

  // Search/filter results (when filters are active)
  const {
    recipes: searchResults,
    fetchNextPage: fetchNextSearchResults,
    hasNextPage: hasMoreSearchResults,
    isFetchingNextPage: isFetchingNextSearchResults,
    isFetching: isSearchFetching,
    isSuccess: isSearchSuccess,
    total: searchTotal,
    isError: isSearchError,
    error: searchError,
    refetch: refetchSearch,
  } = useSearchRecipes({
    query: debouncedSearchQuery,
    sourceType: sourceTypeParam,
    timeFilter: timeFilterParam,
    tags: selectedTags.length > 0 ? selectedTags : undefined,
    ownership: ownershipFilter,
  }, isAuthenticated);

  // Popular tags for this user
  const { data: popularTags } = usePopularTags('user', isAuthenticated);

  // Saved recipes with infinite scroll
  const {
    recipes: savedRecipes,
    total: savedTotal,
    isLoading: isLoadingSaved,
    isError: isSavedRecipesError,
    isSuccess: savedLoaded,
    error: savedRecipesError,
    refetch: refetchSaved,
    fetchNextPage: fetchNextSaved,
    hasNextPage: hasMoreSaved,
    isFetchingNextPage: isFetchingNextSaved,
    isFetching: isFetchingSaved,
  } = useSavedRecipes(isAuthenticated);
  // On a phone that doesn't know the account yet, both lists wait for its check, so its failure is theirs. Once it's known, they load without it.
  const { data: account, isError: accountError, refetch: checkAccount } = useCurrentUserIdentity(isAuthenticated && !(recipesLoaded && savedLoaded));
  const accountFailed = accountError && !account;

  const isLoading = (showOwnRecipes && isLoadingRecipes) || (showSavedRecipes && isLoadingSaved);
  const hasPrimaryLoadError = hasActiveFilters
    ? isSearchError
    : (showOwnRecipes && isRecipesError) || (showSavedRecipes && isSavedRecipesError);

  const handleRefreshAll = useCallback(async () => {
    // The lists load by themselves once it passes.
    if (accountFailed) { await checkAccount(); return; }
    await Promise.all([
      hasActiveFilters ? refetchSearch() : Promise.resolve(),
      showOwnRecipes ? refetchRecipes() : Promise.resolve(),
      showSavedRecipes ? refetchSaved() : Promise.resolve(),
    ]);
  }, [accountFailed, checkAccount, hasActiveFilters, isAuthenticated, refetchRecipes, refetchSaved, refetchSearch, showOwnRecipes, showSavedRecipes]);

  // Handle filter apply
  const handleApplyFilters = useCallback((filters: FilterState) => {
    setOwnershipFilter(filters.ownershipFilter || 'all');
    setSourceFilter(filters.sourceFilter);
    setTimeFilter(filters.timeFilter);
    setSelectedTags(filters.selectedTags);
    setDisplayCount(ITEMS_PER_PAGE);
  }, []);

  // Build current filter state for optimistic filtering
  const currentFilters: SearchFilters = useMemo(() => ({
    query: searchQuery || undefined,
    sourceType: sourceTypeParam,
    timeFilter: timeFilterParam,
    tags: selectedTags.length > 0 ? selectedTags : undefined,
  }), [searchQuery, sourceTypeParam, timeFilterParam, selectedTags]);

  // Combine own recipes with saved recipes based on ownership filter
  const combinedRecipes = useMemo(() => {
    if (hasActiveFilters && isServerSearchCurrent && isSearchSuccess) return searchResults;
    // Optimistic filtering: filter locally while server request is in flight
    // Use server search results if available, otherwise filter locally
    let ownRecipes: RecipeListItem[] | undefined;

    if (hasActiveFilters) {
      // If search results are back, use them; otherwise filter cached data locally
      // Server results for an older (pre-debounce) query would not match the input yet.
      ownRecipes = isServerSearchCurrent && searchResults?.length
        ? searchResults
        : filterRecipesLocally(recipes, currentFilters);
    } else {
      ownRecipes = recipes;
    }

    // Handle "saved only" mode - only show saved recipes
    if (ownershipFilter === 'saved') {
      if (!savedRecipes) return undefined;
      const filteredSaved = hasActiveFilters
        ? filterRecipesLocally(savedRecipes, currentFilters)
        : (sourceTypeParam ? savedRecipes.filter(r => r.source_type === sourceTypeParam) : savedRecipes);
      return filteredSaved;
    }

    if (!ownRecipes) return undefined;

    // Handle "own only" mode - only show own recipes
    if (ownershipFilter === 'own' || !savedRecipes) {
      return ownRecipes;
    }

    // "all" mode - combine own and saved
    const ownIds = new Set(ownRecipes.map(r => r.id));
    const uniqueSaved = savedRecipes.filter(r => !ownIds.has(r.id));

    // Apply filters to saved recipes too (optimistic filtering)
    const filteredSaved = hasActiveFilters
      ? filterRecipesLocally(uniqueSaved, currentFilters)
      : (sourceTypeParam ? uniqueSaved.filter(r => r.source_type === sourceTypeParam) : uniqueSaved);

    // Combine: own recipes first, then saved
    return [...ownRecipes, ...filteredSaved];
  }, [recipes, searchResults, isServerSearchCurrent, isSearchSuccess, savedRecipes, ownershipFilter, hasActiveFilters, sourceTypeParam, currentFilters]);

  // For display, slice to current page
  const needsCheckRecipes = useMemo(() => combinedRecipes?.filter(r => r.review_state && r.review_state !== 'ready'), [combinedRecipes]);
  const filteredRecipes = needsCheckOnly ? needsCheckRecipes : combinedRecipes;
  const displayRecipes = filteredRecipes?.slice(0, displayCount);
  const canEnterRow = useInitialListEntrance(Boolean(displayRecipes?.length));

  const allShownSelected = Boolean(displayRecipes?.length) && displayRecipes!.every(recipe => selectedRecipeIds.has(recipe.id));

  // Determine if there's more to load - either from server or locally
  const hasMoreLocal = filteredRecipes && displayCount < filteredRecipes.length;
  // hasMoreServer depends on ownership filter
  const hasMoreServer = useMemo(() => {
    if (hasActiveFilters) return isServerSearchCurrent && hasMoreSearchResults;
    if (ownershipFilter === 'saved') {
      return hasMoreSaved; // Only check saved when in "Saved Only" mode
    } else if (ownershipFilter === 'own') {
      return hasActiveFilters ? hasMoreSearchResults : hasMoreRecipes; // Only check own recipes
    } else {
      // "all" mode - check both
      return (hasActiveFilters ? hasMoreSearchResults : hasMoreRecipes) || hasMoreSaved;
    }
  }, [ownershipFilter, hasMoreSaved, hasMoreRecipes, hasMoreSearchResults, hasActiveFilters, isServerSearchCurrent]);
  const hasMore = hasMoreLocal || hasMoreServer;
  const needsCheckCount = hasMoreServer || isLoading || hasPrimaryLoadError || (hasActiveFilters && (!isServerSearchCurrent || !isSearchSuccess || isSearchFetching))
    ? undefined : needsCheckRecipes?.length ?? 0;
  const offline = useLibraryOffline(active);
  // A list that can't reach Håfa counts too. A refused sign-in doesn't: the copies won't open either.
  const loadErrors = hasActiveFilters ? [searchError] : [showOwnRecipes && recipesError, showSavedRecipes && savedRecipesError];
  const unreachable = hasPrimaryLoadError && loadErrors.every(error => !error || canRetainRecipeOnError(error));
  const disconnected = offline.disconnected || unreachable;
  const seekingNeedsCheck = needsCheckOnly && !displayRecipes?.length && hasMoreServer && !hasPrimaryLoadError;

  // The API does not filter review state. Search later pages before claiming no matches.
  useEffect(() => {
    if (!isAuthenticated || !seekingNeedsCheck) return;
    if (hasActiveFilters) {
      if (isServerSearchCurrent && !isSearchFetching) void fetchNextSearchResults();
    } else {
      if (showOwnRecipes && hasMoreRecipes && !isLoadingRecipes && !isFetchingRecipes && !isFetchingNextRecipes) void fetchNextRecipes();
      if (showSavedRecipes && hasMoreSaved && !isLoadingSaved && !isFetchingSaved && !isFetchingNextSaved) void fetchNextSaved();
    }
  }, [isAuthenticated, seekingNeedsCheck, hasActiveFilters, isServerSearchCurrent, isSearchFetching,
    fetchNextSearchResults, showOwnRecipes, hasMoreRecipes, isLoadingRecipes, isFetchingRecipes, isFetchingNextRecipes,
    fetchNextRecipes, showSavedRecipes, hasMoreSaved, isLoadingSaved, isFetchingSaved, isFetchingNextSaved, fetchNextSaved,
    combinedRecipes]);


  const refreshLibrary = useCallback(async () => {
    setDisplayCount(ITEMS_PER_PAGE);
    await handleRefreshAll();
  }, [handleRefreshAll]);
  const { isPullRefreshing, onPullRefresh } = usePullToRefresh(refreshLibrary);
  // Only a pull shows the spinner: opening Collections refetches too, and the spinner's room dropped the page about 60 points.
  const collectionsPull = usePullToRefresh(collections.refetch);

  const handleLoadMore = () => {
    if (hasMoreLocal) {
      // First, show more of what we already have
      setDisplayCount(prev => prev + ITEMS_PER_PAGE);
    } else if (hasMoreServer) {
      // Then, fetch more from the server
      if (hasActiveFilters) {
        // Don't page the previous query while a new one is still debouncing.
        if (isServerSearchCurrent) fetchNextSearchResults();
      } else {
        if (showOwnRecipes && hasMoreRecipes) fetchNextRecipes();
        if (showSavedRecipes && hasMoreSaved) fetchNextSaved();
      }
      // Increase display count after fetch
      setDisplayCount(prev => prev + ITEMS_PER_PAGE);
    }
  };

  // Selection mode helpers
  const toggleRecipeSelection = useCallback((recipeId: string) => {
    setSelectedRecipeIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(recipeId)) {
        newSet.delete(recipeId);
      } else {
        newSet.add(recipeId);
      }
      return newSet;
    });
    haptics.light();
  }, []);

  const selectAllRecipes = useCallback(() => {
    if (displayRecipes) {
      setSelectedRecipeIds(previous => new Set([...previous, ...displayRecipes.map(r => r.id)]));
      haptics.medium();
    }
  }, [displayRecipes]);

  const clearSelection = useCallback(() => {
    setSelectedRecipeIds(new Set());
  }, []);

  const exitSelectionMode = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedRecipeIds(new Set());
  }, []);

  const enterSelectionMode = useCallback((initialRecipeId?: string) => {
    // Selection works on recipes; leaving Collections keeps the selection bar and Cancel on screen.
    setSegment('recipes');
    setIsSelectionMode(true);
    if (initialRecipeId) {
      setSelectedRecipeIds(new Set([initialRecipeId]));
    }
    haptics.medium();
  }, []);

  const handleBulkAddComplete = useCallback(() => {
    setShowBulkAddModal(false);
    exitSelectionMode();
    haptics.success();
  }, [exitSelectionMode]);

  const renderItem = ({ item, index }: { item: RecipeListItem; index: number }) => {
    const CardComponent = isGrid ? GridRecipeCard : RecipeCard;
    const isSaved = ownershipFilter === 'saved' || (item.is_saved ?? Boolean(savedRecipes?.some(saved => saved.id === item.id)));

    const isSelected = selectedRecipeIds.has(item.id);

    const handlePress = () => {
      if (isSelectionMode) {
        toggleRecipeSelection(item.id);
      } else {
        haptics.light();
        router.push(`/recipe/${item.id}`);
      }
    };

    const handleLongPress = () => {
      if (!isSelectionMode) {
        enterSelectionMode(item.id);
      }
    };

      return (
        <AnimatedListItem index={index} delay={40} enter={canEnterRow()}>
          <TouchableOpacity
            onPress={handlePress}
            onLongPress={handleLongPress}
            delayLongPress={400}
            activeOpacity={0.9}
            style={styles.gridCardWrapper}
            // VoiceOver focuses the labelled card inside, not this wrapper.
            accessible={false}
          >
            <CardComponent
              recipe={item}
              colors={colors}
              onPress={handlePress}
              isSavedRecipe={isSaved}
              selected={isSelectionMode ? isSelected : undefined}
              opensOffline={disconnected && offline.ids.has(item.id)}
            />
            {isSelectionMode && (
              <RNView
                style={[
                  styles.gridSelectionCheckbox,
                  isSelected && { backgroundColor: colors.tint, borderColor: colors.tint },
                  !isSelected && { backgroundColor: 'rgba(0,0,0,0.5)', borderColor: 'rgba(255,255,255,0.5)' },
                ]}
              >
                {isSelected && (
                  <Ionicons name="checkmark" size={14} color={colors.onTint} />
                )}
              </RNView>
            )}
          </TouchableOpacity>
        </AnimatedListItem>
      );
  };

  // Memoize header to prevent re-render on search change
  const ListHeaderTitle = useCallback(() => {
    // Selection mode header
    if (isSelectionMode) {
      return (
        <RNView style={styles.titleRow}>
          <RNView style={styles.titleLeft}>
            <TouchableOpacity accessibilityRole="button" onPress={exitSelectionMode} style={styles.cancelButton}>
              <Text style={[styles.cancelButtonText, { color: colors.actionText }]}>Cancel</Text>
            </TouchableOpacity>
            <Text style={[styles.selectionCount, { color: colors.text }]}>
              {selectedRecipeIds.size} selected
            </Text>
          </RNView>

          <RNView style={styles.headerActions}>
            <TouchableOpacity
              accessibilityRole="button"
              style={[styles.selectAllButton, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
              onPress={allShownSelected ? clearSelection : selectAllRecipes}
              activeOpacity={0.7}
            >
              <Text style={[styles.selectAllText, { color: colors.actionText }]}>
                {allShownSelected ? 'Deselect all' : 'Select shown'}
              </Text>
            </TouchableOpacity>
          </RNView>
        </RNView>
      );
    }

    return null;
  }, [colors, isSelectionMode, selectedRecipeIds.size, allShownSelected, exitSelectionMode, selectAllRecipes, clearSelection]);

  const filteredEmpty = needsCheckOnly || hasActiveFilters || ownershipFilter !== 'all';
  const clearSearchAndFilters = () => {
    setNeedsCheckOnly(false); setSearchQuery(''); setSourceFilter('all'); setTimeFilter('all');
    setSelectedTags([]); setOwnershipFilter('all'); setDisplayCount(ITEMS_PER_PAGE);
  };

  // Their own library has loaded and holds nothing, so there is nothing to search either.
  const nothingYet = Boolean(isSignedIn) && !filteredEmpty && !hasPrimaryLoadError && recipesLoaded && savedLoaded && !recipes?.length && !savedRecipes?.length;
  // No answer yet, as while the account is still being checked: the recipes are on their way, unless that failed or there is no connection.
  const waiting = Boolean(isSignedIn) && !filteredEmpty && !hasPrimaryLoadError && !(recipesLoaded && savedLoaded);
  const couldntLoad = hasPrimaryLoadError || (waiting && (disconnected || accountFailed));

  const ListEmpty = () => !isSignedIn ? null : seekingNeedsCheck ? (
    <RNView style={styles.emptyContainer}>
      <ActivityIndicator accessibilityLabel="Looking for recipes needing a check" color={colors.actionText} />
      <Text style={{ color: colors.textSecondary }}>Looking for recipes needing a check…</Text>
    </RNView>
  ) : nothingYet ? (
    <EmptyState title="Start with a family recipe" body="Write down the one everyone asks for, or save one from a video, website or photo.">
      <Button title="Write a recipe" onPress={() => router.push('/add-recipe')} style={styles.emptyWrite} />
      <Button title="Import one" variant="ghost" onPress={() => router.push('/')} />
    </EmptyState>
  ) : (
    <RNView style={styles.emptyContainer}>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>
        {couldntLoad ? 'Couldn’t load your recipes' : 'No recipes match'}
      </Text>
      <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
        {couldntLoad ? 'Your recipes are still safe. Check your connection and try again.' : 'Try another search or clear your filters.'}
      </Text>
      <TouchableOpacity
        accessibilityRole="button"
        style={[styles.emptyButton, { backgroundColor: colors.tint }]}
        onPress={couldntLoad ? handleRefreshAll : clearSearchAndFilters}
        activeOpacity={0.8}
      >
        <Ionicons name={couldntLoad ? 'refresh-outline' : 'close-circle-outline'} size={20} color={colors.onTint} />
        <Text style={[styles.emptyButtonText, { color: colors.onTint }]}>{couldntLoad ? 'Try Again' : 'Clear search and filters'}</Text>
      </TouchableOpacity>
      {disconnected && offline.ids.size > 0 && <TouchableOpacity accessibilityRole="button" onPress={() => router.push('/offline-recipes')} style={styles.emptySecondary}>
        <Text style={[styles.emptyButtonText, { color: colors.actionText }]}>{`Open offline recipes · ${offline.ids.size}`}</Text>
      </TouchableOpacity>}
    </RNView>
  );

  const isFetchingMore = isFetchingNextRecipes || isFetchingNextSearchResults || isFetchingNextSaved;

  const ListFooter = () => {
    if (!hasMore) return null;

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
                Load More
              </Text>
              <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
            </>
          )}
        </TouchableOpacity>
      </RNView>
    );
  };

  // Merge server popular tags with all tags present on loaded own/saved recipes so Filters never stop at 10.
  const allFilterTags = useMemo(
    () => mergeFilterTags(popularTags, [...(recipes ?? []), ...(savedRecipes ?? [])], selectedTags),
    [popularTags, recipes, savedRecipes, selectedTags],
  );

  // One row; the chip drops below the switch when large text or a narrow phone leaves no room for both.
  // Sized to the longer "Collections" label so it wraps to full width instead of shrinking beside "Recipes".
  const switchScale = Math.min(1.6, fontScale * appScale);
  const librarySwitch = isSignedIn && !isSelectionMode ? <RNView style={styles.switchRow}>
    <RNView style={[styles.switch, { minWidth: Math.min(Math.ceil(208 * switchScale), width - 2 * layout.margin) }]}>
      <SegmentedControl accessibilityLabel="Library view" value={segment} onChange={setSegment}
        options={[{ value: 'recipes', label: 'Recipes' }, { value: 'collections', label: 'Collections' }]} />
    </RNView>
    <RNView style={styles.makeChip}>
      <Chip label="What can I make?" onPress={() => router.push('/ingredient-search')} accessibilityLabel="What can I make, search by ingredient" />
    </RNView>
  </RNView> : null;
  // Recipes further down the list may need a check; offer to look for them without a row of its own.
  const canLookForChecks = hasMoreServer && !isLoading && !hasPrimaryLoadError && !offline.disconnected && !needsCheckRecipes?.length && !needsCheckOnly;

  return (
    // No touchable around the page: it would stop a drag that starts between two cards (see TapOutside).
    // Not collapsable: iOS only shrinks the large title for a list inside this view, not beside it.
    <View style={styles.container} collapsable={false}>
      {/* Filter Bottom Sheet */}
      <FilterBottomSheet
        visible={active && showFilterModal}
        onClose={() => setShowFilterModal(false)}
        onApply={handleApplyFilters}
        initialFilters={{ sourceFilter, timeFilter, selectedTags, ownershipFilter }}
        popularTags={allFilterTags}
        showOwnershipFilter
      />

      {isSignedIn && <CreateCollectionModal visible={active && showCreateCollection} onClose={() => setShowCreateCollection(false)} />}

      {/* Bulk Add to Collection Modal */}
      <BulkAddToCollectionModal
        visible={active && showBulkAddModal}
        onClose={() => setShowBulkAddModal(false)}
        recipeIds={Array.from(selectedRecipeIds)}
        onComplete={handleBulkAddComplete}
      />

      <RecipeBrowseHeader library actions={[
        { title: isGrid ? 'Switch to list view' : 'Switch to grid view', onPress: toggleViewMode },
        ...(isSignedIn ? [{ title: 'Select recipes', onPress: () => enterSelectionMode() }] : []),
        ...(isSignedIn && canLookForChecks ? [{ title: 'Find recipes that need a check', onPress: () => { setSegment('recipes'); setNeedsCheckOnly(true); setDisplayCount(ITEMS_PER_PAGE); } }] : []),
        ...(isSignedIn && offline.ids.size > 0 ? [{ title: `Offline recipes · ${offline.ids.size}`, onPress: () => router.push('/offline-recipes') }] : []),
      ]} />
      {segment === 'collections' ? (
        <ScrollView ref={collectionsRef} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.listContent, { paddingBottom: endPadding }]}
          {...tabScroll}
          onScroll={onAskPillScroll} scrollEventThrottle={32}
          refreshControl={<RefreshControl refreshing={collectionsPull.isPullRefreshing} onRefresh={collectionsPull.onPullRefresh} tintColor={colors.tint} />}>
          {librarySwitch}
          {collections.isLoading && <ActivityIndicator accessibilityLabel="Loading collections" color={colors.tint} style={{ marginVertical: 24 }} />}
          {collections.isError && <RNView accessibilityRole="alert" style={{ gap: 8, marginBottom: 16 }}>
            <Text style={{ color: colors.textSecondary }}>{collections.data ? 'Couldn’t refresh your collections. Your last loaded collections are still shown.' : 'Couldn’t load your collections. Check your connection and try again.'}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={() => { void collections.refetch(); }} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ color: colors.actionText }}>Try again</Text>
            </TouchableOpacity>
          </RNView>}
          {(collections.data || !collections.isLoading && !collections.isError) && <CollectionGrid collections={collections.data ?? []}
            onOpen={collection => router.push(`/collection/${collection.id}`)} onCreate={() => setShowCreateCollection(true)} />}
        </ScrollView>
      ) : (isLoading || (waiting && !couldntLoad)) && !displayRecipes?.length ? (
        // A scroll view, so iOS insets the skeleton below the large-title bar instead of behind it.
        <ScrollView testID="library-loading" contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingTop: layout.underHeader }}>
          <SkeletonRecipeList count={isGrid ? 6 : 4} layout={isGrid ? 'grid' : 'list'} />
        </ScrollView>
      ) : (
        <FlatList
          ref={listRef}
          {...tabScroll}
          contentInsetAdjustmentBehavior="automatic"
          key={isGrid && !largeText ? 'grid' : 'list'} // Force re-render when changing layout
          data={displayRecipes}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          numColumns={isGrid && !largeText ? 2 : 1}
          columnWrapperStyle={isGrid && !largeText ? styles.gridRow : undefined}
          ListHeaderComponent={<>
            {librarySwitch}
            {/* Signed out, or before the first recipe, there is nothing to search yet. */}
            {isSignedIn && !isSelectionMode && !nothingYet && <SearchRow>
              <SearchField value={searchQuery} onChangeText={text => { setSearchQuery(text); setDisplayCount(ITEMS_PER_PAGE); }} placeholder="Search your recipes" />
              <FilterButton count={activeFilterCount} onPress={() => setShowFilterModal(true)} />
            </SearchRow>}
            <ListHeaderTitle />
            {!isSelectionMode && <LibraryStatus active={active} needsCheck={needsCheckCount} anyToCheck={Boolean(needsCheckRecipes?.length)}
              offline={{ count: offline.ids.size, failed: offline.failed, disconnected }} checking={needsCheckOnly}
              onNeedsCheck={() => { setNeedsCheckOnly(value => !value); setDisplayCount(ITEMS_PER_PAGE); }} />}
            {!isSignedIn && <SignInBanner message="Sign in to save your recipes" detail="Håfa Recipes turns cooking videos, websites and photos into recipes you can keep, plan and shop from." />}
            {/* Selection Action Bar */}
            {isSelectionMode && (
              <RNView style={[styles.selectionActionBar, { backgroundColor: colors.background }]}>
                <RNView style={styles.selectionActionContent}>
                  <Text style={[styles.selectionActionText, { color: colors.textSecondary }]}>
                    {selectedRecipeIds.size} recipe{selectedRecipeIds.size !== 1 ? 's' : ''} selected
                  </Text>
                  <TouchableOpacity
                    style={[
                      styles.addToCollectionButton,
                      { backgroundColor: colors.tint },
                      selectedRecipeIds.size === 0 && { opacity: 0.5 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Add selected recipes to collection"
                    onPress={() => setShowBulkAddModal(true)}
                    disabled={selectedRecipeIds.size === 0}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="folder-outline" size={18} color={colors.onTint} />
                    <Text style={[styles.addToCollectionButtonText, { color: colors.onTint }]}>Add to Collection</Text>
                  </TouchableOpacity>
                </RNView>
              </RNView>
            )}
            {activeFilterCount > 0 && <RNView style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, marginTop: -8, marginBottom: 12 }}>
              <Text style={{ flexShrink: 1, fontSize: 15, lineHeight: 20, color: colors.textSecondary }}>{`Showing: ${[sourceFilter !== 'all' && SOURCE_LABELS[sourceFilter], timeFilter !== 'all' && (timeFilter === 'quick' ? 'Under 30 min' : timeFilter === 'medium' ? '30–60 min' : '60+ min'), ...selectedTags.map(formatTagLabel), ownershipFilter !== 'all' && (ownershipFilter === 'own' ? 'My recipes' : 'Saved')].filter(Boolean).join(', ')}`}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear library filters" onPress={clearSearchAndFilters} hitSlop={{ left: 8, right: 8 }} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ fontSize: 15, lineHeight: 20, color: colors.actionText }}>Clear</Text>
              </TouchableOpacity>
            </RNView>}
          </>}
          ListEmptyComponent={ListEmpty}
          ListFooterComponent={ListFooter}
          contentContainerStyle={[
            styles.listContent,
            {
              paddingBottom: endPadding,
            },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={event => { tabScroll.onScrollBeginDrag(event); Keyboard.dismiss(); }}
          onScroll={onAskPillScroll}
          scrollEventThrottle={32}
          refreshControl={
            <RefreshControl
              refreshing={isPullRefreshing}
              onRefresh={onPullRefresh}
              tintColor={colors.tint}
            />
          }
        />
      )}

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
  switchRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: -5, marginBottom: 7 },
  switch: { flexGrow: 1, flexShrink: 1 },
  makeChip: { maxWidth: '100%' },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: spacing.sm,
  },
  listThumbnail: {
    width: 64,
    height: 64,
    borderRadius: 10,
  },
  listRowBody: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  listRowTitle: {
    fontSize: 15,
    fontFamily: fontFamily.semibold,
    lineHeight: 20,
  },
  cardFooter: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  offlineFooter: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  titleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  // Grid view styles
  gridRow: {
    justifyContent: 'space-between',
    gap: RECIPE_GRID_GAP,
  },
  // Header action buttons
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  emptyTitle: {
    fontSize: fontSize.xl,
    fontFamily: fontFamily.semibold, fontWeight: '600',
    marginBottom: spacing.sm,
  },
  emptySubtitle: {
    fontSize: fontSize.md,
    textAlign: 'center',
    marginBottom: spacing.lg,
  },
  emptyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.lg,
  },
  emptyWrite: { minWidth: 220 },
  emptySecondary: { minHeight: 44, justifyContent: 'center', marginTop: spacing.sm },
  emptyButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontFamily: fontFamily.semibold, fontWeight: '600',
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
  // Grid card wrapper for selection overlay
  gridCardWrapper: {
    position: 'relative',
  },
  gridSelectionCheckbox: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  // Selection mode styles
  cancelButton: {
    marginRight: spacing.sm,
  },
  cancelButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  selectionCount: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  selectAllButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  selectAllText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  selectableCardContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  selectionCheckbox: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.sm,
    marginTop: spacing.sm,
  },
  selectableCardWrapper: {
    flex: 1,
  },
  selectableCardShifted: {
    // Card shrinks slightly when checkbox is visible
  },
  selectionActionBar: {
    marginBottom: spacing.lg,
    paddingVertical: spacing.md,
  },
  selectionActionContent: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectionActionText: {
    fontSize: fontSize.sm,
  },
  addToCollectionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    gap: spacing.xs,
  },
  addToCollectionButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});

/** Keep existing deep links selecting their original scope. */
export default function LegacyRecipeRoute() {
  return <Redirect href={{ pathname: '/(tabs)/recipes', params: { scope: 'library' } }} />;
}
