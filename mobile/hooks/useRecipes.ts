import { useRecipeQueryClient as useQueryClient } from '@/hooks/useRecipeQuery';
import { useRecipeQuery as useQuery, useRecipeMutation as useMutation, useRecipeInfiniteQuery as useInfiniteQuery } from './useRecipeQuery';
import { useQuery as useIdentityQuery } from '@tanstack/react-query';
import { scopedRecipeKey, isCurrentRecipeKey, recipeScope, assertRecipeScope } from '@/lib/recipeQueryScope';
import { useOfflineLease } from './useOfflineLease';
import { useOfflineRecipe } from '@/hooks/useOfflineRecipe';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import type { CapturedRecipeSaveInput } from '@/lib/captureSave';
/**
 * React Query hooks for recipe operations.
 */

import { keepPreviousData, type InfiniteData, type QueryClient, type MutateOptions } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { useAuth } from '@clerk/expo';
import { AppState, AppStateStatus } from 'react-native';
import { api, type CaptureSourceType } from '../lib/api';
import {
  reconcileSavedStateAfterError,
  removeDeletedRecipeFromCache,
  updateSavedStateInRecipePages,
} from '../lib/recipeCache';
import { showToast } from '../lib/toast';
import { haptics } from '../utils/haptics';
import { getApiErrorMessage } from '../lib/apiErrorMessage';
import { importInbox, importInboxRequest, type ImportInboxEntry } from '../lib/importInbox';
import {
  hasDiscoverSearchRequestFilters,
  normalizeDiscoverSearchQuery,
} from '../lib/discoverResults';
import { ExtractRequest, JobStatus, RecipeListItem, PaginatedRecipes, Recipe } from '../types/recipe';
import { findRecipePreview, type RecipePreview } from '../lib/recipePreview';

// Page size for infinite scroll
const PAGE_SIZE = 20;

const LEGACY_ACTIVE_JOB_KEY = 'active_extraction_job';
const ACTIVE_JOB_KEY_PREFIX = 'active_extraction_job_v2';
const MAX_STORED_JOB_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SUCCESS_POLL_DELAY_MS = 2_500;
const MAX_RETRY_POLL_DELAY_MS = 30_000;
const ACTIVE_EXTRACTION_STATUSES: JobStatus['status'][] = ['queued', 'claimed', 'processing'];

type StoredExtractionRequest =
  | { kind: 'extract'; payload: ExtractRequest }
  | { kind: 'reextract'; recipeId: string; location: string };

type StoredExtractionJob = {
  userId: string;
  jobId: string | null;
  idempotencyKey: string;
  startTime: number;
  request: StoredExtractionRequest;
};

const activeJobKey = (userId: string) =>
  `${ACTIVE_JOB_KEY_PREFIX}:${encodeURIComponent(userId)}`;

const createIdempotencyKey = (kind: StoredExtractionRequest['kind']) =>
  `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

const transportRetryDelay = (failureCount: number) => {
  const exponential = Math.min(
    MAX_RETRY_POLL_DELAY_MS,
    SUCCESS_POLL_DELAY_MS * (2 ** Math.min(failureCount, 4)),
  );
  return Math.round(exponential * (0.8 + Math.random() * 0.4));
};

const serverAwarePollDelay = (status: JobStatus) => {
  if (!status.next_attempt_at) return SUCCESS_POLL_DELAY_MS;
  const untilRetry = new Date(status.next_attempt_at).getTime() - Date.now();
  return Math.min(15_000, Math.max(SUCCESS_POLL_DELAY_MS, untilRetry + 500));
};

// Query keys
// Filter types
export type SearchFilters = {
  query?: string;
  sourceType?: string;
  timeFilter?: string;
  tags?: string[];
  extractorId?: string;
  extractorName?: string; // For display purposes
  mealType?: string;
  ownership?: 'own' | 'saved' | 'all';
};

export const recipeKeys = {
  all: ['recipes'] as const,
  plannerSearch: () => [...recipeKeys.all, 'plannerSearch'] as const,
  lists: () => [...recipeKeys.all, 'list'] as const,
  list: (filters: { limit?: number; offset?: number; sourceType?: string }) =>
    scopedRecipeKey([...recipeKeys.lists(), filters]),
  infinite: (sourceType?: string) => scopedRecipeKey([...recipeKeys.all, 'infinite', sourceType]),
  recentRoot: () => [...recipeKeys.all, 'recent'] as const,
  infiniteSearch: (filters: SearchFilters) => scopedRecipeKey([...recipeKeys.all, 'infiniteSearch', filters]),
  recent: (limit?: number) => scopedRecipeKey([...recipeKeys.all, 'recent', limit]),
  search: (filters: SearchFilters) => scopedRecipeKey([...recipeKeys.all, 'search', filters]),
  details: () => [...recipeKeys.all, 'detail'] as const,
  detail: (id: string) => scopedRecipeKey([...recipeKeys.details(), id]),
  countRoot: () => [...recipeKeys.all, 'count'] as const,
  count: (sourceType?: string) => scopedRecipeKey([...recipeKeys.all, 'count', sourceType]),
  popularTags: (scope: 'user' | 'public') => scopedRecipeKey([...recipeKeys.all, 'popularTags', scope]),
  availableMealTypes: (scope: 'public' | 'library', sourceType?: string) =>
    scopedRecipeKey([...recipeKeys.all, 'availableMealTypes', scope, sourceType ?? 'all']),
  // Saved recipes
  saved: () => ['savedRecipes'] as const,
  savedInfinite: () => scopedRecipeKey([...recipeKeys.saved(), 'infinite']),
  // Discover (public recipes)
  discover: () => ['discover'] as const,
  discoverList: (filters: { limit?: number; offset?: number; sourceType?: string }) =>
    scopedRecipeKey([...recipeKeys.discover(), 'list', filters]),
  discoverInfinite: (sourceType?: string) => scopedRecipeKey([...recipeKeys.discover(), 'infinite', sourceType]),
  discoverFeed: (
    sourceType?: string,
    sort: DiscoverSort = 'recent',
    mealType?: string,
  ) => scopedRecipeKey([...recipeKeys.discoverInfinite(sourceType), sort, mealType]),
  discoverInfiniteSearch: (filters: SearchFilters) => scopedRecipeKey([...recipeKeys.discover(), 'infiniteSearch', filters]),
  discoverSearch: (filters: SearchFilters) => scopedRecipeKey([...recipeKeys.discover(), 'search', filters]),
  discoverCount: (sourceType?: string) => scopedRecipeKey([...recipeKeys.discover(), 'count', sourceType]),
  topContributors: () => scopedRecipeKey([...recipeKeys.discover(), 'topContributors']),
  // Ingredient search
  byIngredients: (ingredients: string[], includeSaved: boolean, includePublic: boolean) => 
    scopedRecipeKey([...recipeKeys.all, 'byIngredients', ingredients.join(','), includeSaved, includePublic]),
};

export const extractionJobKeys = {
  all: ['extractionJobs'] as const,
  recent: (
    userId: string | null | undefined,
    jobKind: 'extract' | 'reextract' | undefined = 'extract',
  ) => [...extractionJobKeys.all, 'recent', userId, jobKind] as const,
  active: (userId: string | null | undefined) =>
    [...extractionJobKeys.all, 'active', userId] as const,
};

const currentUserIdentityKey = (clerkUserId: string | null | undefined) =>
  ['currentUserIdentity', clerkUserId, recipeScope()] as const;

/** Resolve a replaceable auth subject to Håfa's durable application owner. */
export function useCurrentUserIdentity(enabled = true) {
  const { isLoaded, userId: clerkUserId } = useAuth();
  const lease = useOfflineLease(clerkUserId);
  const query = useIdentityQuery({
    queryKey: currentUserIdentityKey(clerkUserId),
    queryFn: () => api.getCurrentUserIdentity(),
    enabled: enabled && isLoaded && Boolean(clerkUserId),
    staleTime: Infinity,
  });
  return { ...query, data: lease ? { id: lease.owner } : undefined };
}

function setDiscoverSavedState(
  queryClient: QueryClient,
  recipeId: string,
  isSaved: boolean,
) {
  queryClient.setQueriesData<InfiniteData<PaginatedRecipes>>(
    { queryKey: recipeKeys.discover() },
    (data) => updateSavedStateInRecipePages(data, recipeId, isSaved),
  );
}

export function invalidateCreatedRecipeQueries(queryClient: QueryClient, recipeId?: string | null) {
  queryClient.invalidateQueries({ queryKey: recipeKeys.plannerSearch() });
  queryClient.invalidateQueries({ queryKey: recipeKeys.lists() });
  queryClient.invalidateQueries({ queryKey: recipeKeys.recentRoot() });
  queryClient.invalidateQueries({ queryKey: recipeKeys.countRoot() });
  queryClient.invalidateQueries({ queryKey: recipeKeys.discover() });
  queryClient.invalidateQueries({ queryKey: recipeKeys.popularTags('public') });
  queryClient.invalidateQueries({ queryKey: recipeKeys.topContributors() });
  if (recipeId) queryClient.invalidateQueries({ queryKey: recipeKeys.detail(recipeId) });
}

// ============================================================
// Query Hooks
// ============================================================

/**
 * Fetch all recipes with infinite scroll pagination
 */
export function useInfiniteRecipes(sourceType?: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: recipeKeys.infinite(sourceType),
    queryFn: ({ pageParam = 0 }) => api.getRecipes(PAGE_SIZE, pageParam, sourceType),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Helper hook that flattens infinite query pages into a single array
 */
export function useRecipes(sourceType?: string, enabled = true) {
  const query = useInfiniteRecipes(sourceType, enabled);
  
  const recipes = useMemo(() => {
    if (!query.data?.pages) return [];
    return query.data.pages.flatMap(page => page.items);
  }, [query.data?.pages]);
  
  const total = query.data?.pages[0]?.total ?? 0;
  
  return {
    ...query,
    recipes,
    total,
    hasMore: query.hasNextPage,
  };
}

/**
 * Fetch recent recipes
 */
export function useRecentRecipes(limit = 10) {
  return useQuery({
    queryKey: recipeKeys.recent(limit),
    queryFn: () => api.getRecentRecipes(limit),
  });
}

const COVER_POLL_INTERVAL_MS = 3_000;
const COST_POLL_INTERVAL_MS = 1_500;
const MAX_COST_WAIT_MS = 20_000;
const MAX_COVER_WAIT_MS = 5 * 60_000;

/** Poll for pending recipe updates while this account is visible online. */
export function useRecipe(id: string, enabled = true) {
  const authority = recipeScope();
  const queryClient = useQueryClient();
  const { userId, isLoaded } = useAuth();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [connected, setConnected] = useState<boolean | null>(null);
  const [, updateClock] = useState(0);
  const mountedDetail = useRef(true);
  const networkRevision = useRef(0);
  const requestScope = useRef({ userId, foreground, connected });
  requestScope.current = { userId, foreground, connected };
  const coverWindow = useRef<{ key: string; deadline: number } | null>(null);
  const costWindow = useRef<{ key: string; deadline: number } | null>(null);
  const previousPhoto = useRef<{ id: string; userId: typeof userId; url: string | null } | null>(null);

  useEffect(() => {
    let mounted = true;
    mountedDetail.current = true;
    let unsubscribe: (() => void) | undefined;
    const appState = AppState.addEventListener('change', (state) => {
      if (!mounted) return;
      requestScope.current.foreground = state === 'active';
      setForeground(state === 'active');
    });
    const updateConnection = (state: Awaited<ReturnType<typeof NetInfo.fetch>>) => {
      if (!mounted) return;
      const online = state.isConnected === null ? null
        : state.isConnected === true && state.isInternetReachable !== false;
      requestScope.current.connected = online;
      setConnected(online);
    };
    // NetInfo is already part of native query lifecycle. A lazy import here can
    // fail to load Metro's split URL when dependencies live outside a worktree.
    try {
      unsubscribe = NetInfo.addEventListener((state) => {
        networkRevision.current += 1;
        updateConnection(state);
      });
    } catch {
      // An unavailable observer is unknown connectivity, not proof of offline.
      // On-demand reads still work; cover polling requires confirmed online.
    }
    const revision = networkRevision.current;
    // Bootstrap independently of the first listener event; ignore stale probes.
    void Promise.resolve().then(() => NetInfo.fetch()).then(state => {
      if (networkRevision.current === revision) updateConnection(state);
    }).catch(() => undefined);
    return () => {
      mounted = false;
      mountedDetail.current = false;
      appState.remove();
      unsubscribe?.();
    };
  }, []);

  const pendingDeadline = (recipe?: Recipe) => {
    if (!recipe?.thumbnail_pending || !recipe.thumbnail_pending_until) return 0;
    const serverDeadline = Date.parse(recipe.thumbnail_pending_until);
    if (!Number.isFinite(serverDeadline)) return 0;
    const key = JSON.stringify([id, userId, recipe.content_revision, recipe.thumbnail_pending_until]);
    if (coverWindow.current?.key !== key) {
      coverWindow.current = { key, deadline: Math.min(serverDeadline, Date.now() + MAX_COVER_WAIT_MS) };
    }
    return coverWindow.current.deadline;
  };

  const query = useQuery({
    queryKey: recipeKeys.detail(id),
    queryFn: async ({ signal }) => {
      const requestUser = userId;
      const assertCurrent = () => {
        const scope = requestScope.current;
        if (signal.aborted || scope.userId !== requestUser) {
          throw new CaptureAccountChangedError();
        }
      };
      const assertCanRequest = () => {
        assertCurrent();
        const scope = requestScope.current;
        if (!scope.foreground || scope.connected === false) throw new Error('Recipe refresh paused');
      };
      assertCanRequest();
      const recipe = await api.getRecipe(id, signal, assertCanRequest);
      assertCurrent();
      return recipe;
    },
    enabled: enabled && !!id && isLoaded && foreground && connected !== false,
    retry: (failureCount, error) => !(error instanceof CaptureAccountChangedError)
      && requestScope.current.foreground && requestScope.current.connected !== false && failureCount < 1,
    refetchInterval: (currentQuery) => {
      if (!foreground || connected !== true || currentQuery.state.status === 'error') return false;
      const recipe = currentQuery.state.data;
      const pendingCost = recipe?.cost_estimate_pending_until;
      if (pendingCost && Number.isFinite(Date.parse(pendingCost))) {
        // The API sends this marker only while the estimate is pending on its clock.
        const key = JSON.stringify([id, userId, pendingCost]);
        const now = performance.now();
        if (costWindow.current?.key !== key) {
          costWindow.current = { key, deadline: now + MAX_COST_WAIT_MS };
        }
        if (costWindow.current.deadline - now > COST_POLL_INTERVAL_MS) return COST_POLL_INTERVAL_MS;
      }
      const remaining = pendingDeadline(recipe) - Date.now();
      return remaining > COVER_POLL_INTERVAL_MS ? COVER_POLL_INTERVAL_MS : false;
    },
    refetchIntervalInBackground: false,
  });
  const refetch = useCallback(async (...args: Parameters<typeof query.refetch>) => {
    assertRecipeScope(authority);
    if (!mountedDetail.current || !enabled || !id || !isLoaded || !requestScope.current.foreground) return query;
    // Explicit Retry rechecks the native state, even if its listener is delayed.
    // A stalled native probe must not prevent an on-demand request indefinitely.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const revision = networkRevision.current;
    try {
      const state = await Promise.race([
        // refresh() forces a native read; fetch() may return the cached offline state.
        Promise.resolve().then(() => NetInfo.refresh()),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_500); }),
      ]);
      assertRecipeScope(authority);
      if (mountedDetail.current && state && networkRevision.current === revision) {
        const online = state.isConnected === null ? null
          : state.isConnected === true && state.isInternetReachable !== false;
        requestScope.current.connected = online;
        setConnected(online);
      }
    } catch {
      assertRecipeScope(authority);
      // Keep the last known connection state when the native probe is unavailable.
    } finally { clearTimeout(timer); }
    if (!mountedDetail.current || !requestScope.current.foreground || requestScope.current.connected === false) return query;
    return query.refetch(...args);
  }, [authority, enabled, id, isLoaded, query.refetch]);
  const offline = useOfflineRecipe(id, userId, query.data, query.error, connected === true && !query.error, refetch);
  const deadline = pendingDeadline(query.data);
  const thumbnailPending = deadline > Date.now();
  const hasData = query.data !== undefined;
  // Title and photo from an already-cached card, shown while the full recipe loads.
  const preview = useMemo<RecipePreview | null>(() => {
    // Skip until auth settles so a previous account's cache never fills the screen.
    if (hasData || !enabled || !id || !isLoaded) return null;
    const cached = [recipeKeys.all, recipeKeys.saved(), recipeKeys.discover()].flatMap((queryKey) =>
      queryClient.getQueriesData({ queryKey, predicate: (cachedQuery) => isCurrentRecipeKey(cachedQuery.queryKey) && cachedQuery.queryKey[1] !== 'detail' })
        .map(([, data]) => data));
    return findRecipePreview(cached, id);
  }, [hasData, enabled, id, isLoaded, queryClient, userId, authority]);

  // Expire the visible status even if requests are paused, failed, or the last poll hangs.
  useEffect(() => {
    if (!thumbnailPending) return;
    const timer = setTimeout(() => updateClock((value) => value + 1), deadline - Date.now());
    return () => clearTimeout(timer);
  }, [deadline, thumbnailPending]);

  useEffect(() => {
    if (!query.data || !foreground || !connected) return;
    const url = query.data.thumbnail_url?.trim() || null;
    const previous = previousPhoto.current;
    previousPhoto.current = { id, userId, url };
    if (!previous || previous.id !== id || previous.userId !== userId || previous.url === url || !url) return;
    // Cover changes affect all card feeds, but must never refetch this detail recursively.
    void queryClient.invalidateQueries({ predicate: (cached) => {
      const root = cached.queryKey[0];
      const feed = cached.queryKey[1];
      return (root === 'recipes' && ['list', 'infinite', 'recent', 'search', 'infiniteSearch', 'byIngredients'].includes(String(feed)))
        || root === 'savedRecipes'
        || (root === 'discover' && ['list', 'infinite', 'search', 'infiniteSearch'].includes(String(feed)));
    } }, { cancelRefetch: false });
  }, [query.data, id, userId, queryClient, foreground, connected]);

  return {
    ...query,
    refetch,
    isOffline: connected === false,
    data: query.data && offline.allowed ? query.data : offline.recipe,
    offlineSavedAt: offline.savedAt,
    usingOffline: !query.data && !!offline.recipe || connected === false && !!offline.recipe,
    isLoading: offline.loading && !query.data || query.isLoading || (query.isPending && enabled && foreground && !!id
      && connected !== false),
    thumbnailPending,
    preview,
  };
}

/** Planner searches the entire eligible scope, even with an empty query. */
export function usePlannerRecipeSearch(
  scope: 'all' | 'mine' | 'saved' | 'discover', filters: SearchFilters, enabled = true,
) {
  return useInfiniteQuery({
    queryKey: [...recipeKeys.plannerSearch(), scope, filters],
    queryFn: ({ pageParam = 0, signal }) => scope === 'discover'
      ? api.searchPublicRecipes(filters.query || '', PAGE_SIZE, pageParam, undefined, filters.timeFilter, filters.tags, undefined, undefined, signal)
      : api.searchRecipes(filters.query || '', PAGE_SIZE, pageParam, undefined, filters.timeFilter, filters.tags, signal, scope === 'mine' ? 'own' : scope),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.has_more ? lastPage.offset + lastPage.limit : undefined,
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Search and filter recipes with infinite scroll
 */
export function useInfiniteSearchRecipes(filters: SearchFilters, enabled = true) {
  const { query, sourceType, timeFilter, tags, ownership } = filters;
  const hasFilters = query || sourceType || timeFilter || (tags && tags.length > 0);
  
  return useInfiniteQuery({
    queryKey: recipeKeys.infiniteSearch(filters),
    queryFn: ({ pageParam = 0, signal }) =>
      api.searchRecipes(query || '', PAGE_SIZE, pageParam, sourceType, timeFilter, tags, signal, ownership),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled: enabled && !!hasFilters,
    staleTime: 30_000,
  });
}

/**
 * Helper hook that flattens search results into a single array
 */
export function useSearchRecipes(filters: SearchFilters, enabled = true) {
  const { query, sourceType, timeFilter, tags } = filters;
  const hasFilters = query || sourceType || timeFilter || (tags && tags.length > 0);
  
  const infiniteQuery = useInfiniteSearchRecipes(filters, enabled);
  
  const recipes = useMemo(() => {
    if (!infiniteQuery.data?.pages) return [];
    return infiniteQuery.data.pages.flatMap(page => page.items);
  }, [infiniteQuery.data?.pages]);
  
  const total = infiniteQuery.data?.pages[0]?.total ?? 0;
  
  return {
    ...infiniteQuery,
    data: hasFilters ? recipes : undefined, // Keep existing behavior for backward compat
    recipes,
    total,
    hasMore: infiniteQuery.hasNextPage,
  };
}

/**
 * Search recipes by ingredients ("What can I make with...?")
 */
export function useSearchByIngredients(
  ingredients: string[],
  includeSaved = true,
  includePublic = true,
  enabled = true
) {
  return useQuery({
    queryKey: recipeKeys.byIngredients(ingredients, includeSaved, includePublic),
    queryFn: () => api.searchByIngredients(ingredients, includeSaved, includePublic),
    enabled: enabled && ingredients.length > 0,
    staleTime: 30_000,
  });
}

/**
 * Get recipe count with optional source filter
 */
export function useRecipeCount(sourceType?: string, enabled = true) {
  return useQuery({
    queryKey: recipeKeys.count(sourceType),
    queryFn: () => api.getRecipeCount(sourceType),
    enabled,
  });
}

/**
 * Get available locations
 */
export function useLocations() {
  return useIdentityQuery({
    queryKey: ['locations'],
    queryFn: () => api.getLocations(),
    staleTime: Infinity, // Locations don't change
  });
}

/** Keep a small, owner-scoped history of durable extraction jobs. */
export function useExtractionJobs(
  jobKind: 'extract' | 'reextract' | undefined = 'extract',
  enabled = true,
) {
  const identity = useCurrentUserIdentity(enabled);
  const durableUserId = identity.data?.id;
  return useIdentityQuery({
    queryKey: extractionJobKeys.recent(durableUserId, jobKind),
    queryFn: () => api.getExtractionJobs({ limit: 8, jobKind, includeCancelled: false }),
    enabled: enabled && identity.isSuccess && Boolean(durableUserId),
    staleTime: 15_000,
    refetchInterval: (query) => (
      query.state.data?.some((job) => ACTIVE_EXTRACTION_STATUSES.includes(job.status))
        ? SUCCESS_POLL_DELAY_MS
        : false
    ),
  });
}

// ============================================================
// Mutation Hooks
// ============================================================

/**
 * Extract a recipe from URL (sync - legacy)
 */
export function useExtractRecipe() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: ExtractRequest) => api.extractRecipe(request),
    onSuccess: (recipe) => invalidateCreatedRecipeQueries(queryClient, recipe.id),
  });
}

/**
 * Async extraction with progress polling.
 * Supports background extraction - user can leave and come back.
 */
export function useAsyncExtractionController() {
  const queryClient = useQueryClient();
  const { userId: clerkUserId, isLoaded: isAuthLoaded } = useAuth();
  const identity = useCurrentUserIdentity();
  const durableUserId = identity.data?.id;
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const [terminalState, setTerminalState] = useState<'failed' | 'cancelled' | 'expired' | null>(null);
  const [canRetryStart, setCanRetryStart] = useState(false);
  const [jobKind, setJobKind] = useState<StoredExtractionRequest['kind']>('extract');
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [hasHydratedStoredJob, setHasHydratedStoredJob] = useState(false);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [elapsedTime, setElapsedTime] = useState(0);
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollingGenerationRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const currentJobIdRef = useRef<string | null>(null);
  const currentStartTimeRef = useRef<number | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const startingRef = useRef(false);
  const controllerMountedRef = useRef(true);
  const identityEpochRef = useRef(0);
  const currentOwnerRef = useRef(durableUserId);
  currentOwnerRef.current = durableUserId;

  const activeJobsQuery = useIdentityQuery({
    queryKey: extractionJobKeys.active(durableUserId),
    queryFn: () => api.getExtractionJobs({ limit: 1, activeOnly: true }),
    enabled: Boolean(
      isAuthLoaded && clerkUserId && identity.isSuccess && durableUserId &&
      hasHydratedStoredJob && !jobId && !isStarting && !canRetryStart,
    ),
    staleTime: 0,
    refetchInterval: 15_000,
  });

  const stopPollingTimers = useCallback((updateState = true) => {
    pollingGenerationRef.current += 1;
    if (pollTimeoutRef.current) clearTimeout(pollTimeoutRef.current);
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    pollTimeoutRef.current = null;
    timerIntervalRef.current = null;
    if (updateState) setIsPolling(false);
  }, []);

  useEffect(() => {
    controllerMountedRef.current = true;
    return () => {
      // Identity binding can unmount this controller before the API token getter
      // changes accounts. Invalidate pending storage/token continuations, keeping
      // their owner-scoped receipt available for the original account to recover.
      controllerMountedRef.current = false;
      identityEpochRef.current += 1;
      stopPollingTimers(false);
    };
  }, [stopPollingTimers]);

  const clearActiveJob = useCallback(async () => {
    if (!durableUserId) return;
    try {
      await AsyncStorage.removeItem(activeJobKey(durableUserId));
    } catch {
      // Non-critical: a terminal entry is ignored once it ages out or is replaced.
    }
  }, [durableUserId]);

  const saveActiveJob = useCallback(async (storedJob: StoredExtractionJob) => {
    try {
      await AsyncStorage.setItem(activeJobKey(storedJob.userId), JSON.stringify(storedJob));
    } catch {
      // The server still owns the durable job if local persistence is unavailable.
    }
  }, []);

  const invalidateCompletedRecipe = useCallback((recipeId?: string | null) => {
    invalidateCreatedRecipeQueries(queryClient, recipeId);
  }, [queryClient]);

  const startPolling = useCallback((id: string, startedAt: number) => {
    const identityEpoch = identityEpochRef.current;
    const isCurrentOwner = () => controllerMountedRef.current && identityEpoch === identityEpochRef.current && currentOwnerRef.current === durableUserId;
    if (!isCurrentOwner()) return;
    stopPollingTimers(false);
    const generation = pollingGenerationRef.current;
    currentJobIdRef.current = id;
    currentStartTimeRef.current = startedAt;
    setJobId(id);
    setStartTime(startedAt);
    setElapsedTime(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    setIsPolling(true);

    timerIntervalRef.current = setInterval(() => {
      setElapsedTime(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1_000);

    const scheduleNext = (poll: (failures: number) => Promise<void>, delay: number, failures: number) => {
      if (generation !== pollingGenerationRef.current || appStateRef.current !== 'active') return;
      pollTimeoutRef.current = setTimeout(() => void poll(failures), delay);
    };

    const poll = async (consecutiveFailures = 0): Promise<void> => {
      if (generation !== pollingGenerationRef.current || appStateRef.current !== 'active') return;
      if (pollInFlightRef.current) {
        scheduleNext(poll, 500, consecutiveFailures);
        return;
      }

      pollInFlightRef.current = true;
      try {
        const status = await api.getJobStatus(id);
        if (generation !== pollingGenerationRef.current || !isCurrentOwner()) return;

        setJobStatus(status);
        if (durableUserId) {
          queryClient.setQueryData<JobStatus[]>(
            extractionJobKeys.active(durableUserId),
            ACTIVE_EXTRACTION_STATUSES.includes(status.status) ? [status] : [],
          );
        }
        setConnectionNotice(null);
        setError(null);
        setTerminalState(null);

        if (status.status === 'completed') {
          stopPollingTimers();
          await clearActiveJob();
          if (!isCurrentOwner()) return;
          invalidateCompletedRecipe(status.recipe_id);
          queryClient.invalidateQueries({ queryKey: extractionJobKeys.all });
          return;
        }

        if (status.status === 'failed' || status.status === 'cancelled' || status.status === 'expired') {
          stopPollingTimers();
          await clearActiveJob();
          if (!isCurrentOwner()) return;
          queryClient.invalidateQueries({ queryKey: extractionJobKeys.all });
          setTerminalState(status.status);
          if (status.status === 'cancelled') {
            setError('This import was cancelled. You can start it again whenever you are ready.');
          } else if (status.status === 'expired') {
            setError('This import expired before it finished. Please start it again.');
          } else {
            setError(status.error_message || 'We couldn’t finish this import. Please try again.');
          }
          return;
        }

        scheduleNext(poll, serverAwarePollDelay(status), 0);
      } catch (pollError: any) {
        if (generation !== pollingGenerationRef.current || !isCurrentOwner()) return;
        const responseStatus = pollError?.response?.status;

        if (responseStatus === 404) {
          stopPollingTimers();
          await clearActiveJob();
          if (!isCurrentOwner()) return;
          setTerminalState('failed');
          setError('We couldn’t find this import. It may have expired; please start it again.');
          return;
        }

        const nextFailureCount = consecutiveFailures + 1;
        setConnectionNotice(
          responseStatus === 401
            ? 'Your session is reconnecting. Your import is still safe.'
            : 'Connection is unstable. Your import is still running and we’ll keep checking.',
        );
        scheduleNext(poll, transportRetryDelay(nextFailureCount), nextFailureCount);
      } finally {
        pollInFlightRef.current = false;
      }
    };

    void poll();
  }, [clearActiveJob, durableUserId, invalidateCompletedRecipe, queryClient, stopPollingTimers]);

  const restoreJob = useCallback((status: JobStatus) => {
    if (canRetryStart) {
      setError('Reconnect to confirm the pending import before opening another.');
      return;
    }
    if (currentJobIdRef.current !== status.id) setRequestKey(null);
    currentJobIdRef.current = status.id;
    setJobKind(status.job_kind || 'extract');
    setJobStatus(status);
    setJobId(status.id);
    setCanRetryStart(false);
    setIsStarting(false);
    setConnectionNotice(null);
    setError(null);
    setTerminalState(null);
    const parsedStartTime = status.created_at ? new Date(status.created_at).getTime() : NaN;
    const restoredStartTime = Number.isFinite(parsedStartTime) ? parsedStartTime : Date.now();
    setStartTime(restoredStartTime);
    setElapsedTime(Math.max(0, Math.floor((Date.now() - restoredStartTime) / 1_000)));

    if (ACTIVE_EXTRACTION_STATUSES.includes(status.status)) {
      startPolling(status.id, restoredStartTime);
      return;
    }

    stopPollingTimers();
    if (status.status === 'failed' || status.status === 'expired' || status.status === 'cancelled') {
      setTerminalState(status.status);
      setError(
        status.error_message || (
          status.status === 'expired'
            ? 'This import expired before it finished. Please start it again.'
            : status.status === 'cancelled'
              ? 'This import was cancelled. You can start it again whenever you are ready.'
              : 'We couldn’t finish this import. Please try again.'
        ),
      );
    }
  }, [canRetryStart, startPolling, stopPollingTimers]);

  const beginStoredRequest = useCallback(async (storedJob: StoredExtractionJob, expectedEpoch = identityEpochRef.current) => {
    const identityEpoch = expectedEpoch;
    const isCurrentOwner = () => controllerMountedRef.current && identityEpoch === identityEpochRef.current && currentOwnerRef.current === storedJob.userId;
    const assertCurrentOwner = () => {
      if (!isCurrentOwner()) throw new Error('Your account changed. This import is still saved for its original account.');
    };
    assertCurrentOwner();
    setIsStarting(true);
    setJobStatus(null);
    setRequestKey(storedJob.idempotencyKey);
    setCanRetryStart(false);
    setError(null);
    setConnectionNotice(null);
    setTerminalState(null);
    setJobKind(storedJob.request.kind);

    const acceptJob = async (jobId: string, recipeId?: string | null, isExisting = false) => {
      await saveActiveJob({ ...storedJob, jobId });
      assertCurrentOwner();
      setJobId(jobId);
      setStartTime(storedJob.startTime);
      startPolling(jobId, storedJob.startTime);
      setIsStarting(false);
      queryClient.invalidateQueries({ queryKey: extractionJobKeys.all });
      return {
        status: 'processing' as const,
        jobId,
        recipeId: recipeId ?? undefined,
        isExisting,
      };
    };

    try {
      const result = storedJob.request.kind === 'extract'
        ? await api.startAsyncExtraction(storedJob.request.payload, storedJob.idempotencyKey, assertCurrentOwner)
        : await api.startReExtraction(
            storedJob.request.recipeId,
            storedJob.request.location,
            storedJob.idempotencyKey,
            assertCurrentOwner,
          );

      if (!isCurrentOwner()) {
        if (result.job_id) await saveActiveJob({ ...storedJob, jobId: result.job_id });
        assertCurrentOwner();
      }

      if (result.status === 'completed' && !result.job_id) {
        if (!result.recipe_id) throw new Error('The finished import did not include a recipe.');
        await clearActiveJob();
        assertCurrentOwner();
        setIsStarting(false);
        invalidateCompletedRecipe(result.recipe_id);
        setJobStatus({
          id: '',
          url: storedJob.request.kind === 'extract' ? storedJob.request.payload.url : '',
          status: 'completed',
          progress: 100,
          current_step: 'complete',
          message: 'Recipe already exists',
          recipe_id: result.recipe_id,
          error_message: null,
        });
        return {
          status: 'completed' as const,
          jobId: undefined,
          recipeId: result.recipe_id,
          isExisting: true,
        };
      }

      if (!result.job_id) throw new Error('The server didn’t start the import.');

      return await acceptJob(result.job_id, result.recipe_id, Boolean(result.is_existing));
    } catch (startError: any) {
      if (!isCurrentOwner()) throw startError;
      const responseStatus = startError?.response?.status as number | undefined;
      const potentiallyRejected = !storedJob.jobId && responseStatus !== undefined &&
        [400, 403, 404, 409, 422].includes(responseStatus);
      let definitivelyRejected = false;
      if (potentiallyRejected) {
        try {
          // Policy or payload checks may reject a replay of an accepted job.
          // Only an owner-scoped, exact-key lookup can rule out that acceptance.
          const jobs = await api.getExtractionJobs({ limit: 1, includeCancelled: true,
            jobKind: storedJob.request.kind, idempotencyKey: storedJob.idempotencyKey });
          assertCurrentOwner();
          if (jobs.length) return await acceptJob(jobs[0].id, jobs[0].recipe_id, true);
          if (storedJob.request.kind === 'extract' && storedJob.idempotencyKey.startsWith('share:')) {
            // Reconnect has no intake promise to notify. Persist the exact claim's
            // rejection before retiring its pointer or allowing a sibling to start.
            await importInbox.rejectSubmission(storedJob.idempotencyKey.slice('share:'.length), storedJob.userId,
              getApiErrorMessage(startError, 'We couldn’t start this import.'));
          }
          assertCurrentOwner();
          await clearActiveJob();
          definitivelyRejected = true;
        } catch {
          // If lookup or reconciliation is unavailable, retain the receipt and claim.
          definitivelyRejected = false;
        }
        assertCurrentOwner();
      }
      setCanRetryStart(!definitivelyRejected);
      setIsStarting(false);
      const message = definitivelyRejected
        ? getApiErrorMessage(startError, 'We couldn’t start this import.')
        : responseStatus === 401
          ? 'Your session needs to reconnect. Reconnect to safely check the same import.'
          : responseStatus === 429
            ? 'Importing is busy right now. Reconnect shortly to safely check the same import.'
            : 'We could not confirm the start because the connection dropped. Reconnect to safely check the same request.';
      setTerminalState('failed');
      setError(message);
      throw Object.assign(new Error(message), { startRejected: definitivelyRejected });
    }
  }, [clearActiveJob, invalidateCompletedRecipe, queryClient, saveActiveJob, startPolling]);

  const retryPendingStart = useCallback(async () => {
    if (!durableUserId || startingRef.current) return;
    startingRef.current = true;
    const identityEpoch = identityEpochRef.current;
    const isCurrentOwner = () => controllerMountedRef.current && identityEpoch === identityEpochRef.current && currentOwnerRef.current === durableUserId;
    try {
      const raw = await AsyncStorage.getItem(activeJobKey(durableUserId));
      if (!isCurrentOwner()) return;
      if (!raw) {
        setCanRetryStart(false);
        setError('That import is no longer available. Please start again.');
        return;
      }
      const storedJob = JSON.parse(raw) as StoredExtractionJob;
      if (storedJob.userId !== durableUserId || storedJob.jobId) {
        setCanRetryStart(false);
        if (storedJob.userId === durableUserId && storedJob.jobId) startPolling(storedJob.jobId, storedJob.startTime);
        return;
      }
      await beginStoredRequest(storedJob, identityEpoch);
    } catch {
      // beginStoredRequest already preserves the pending key and friendly error.
    } finally {
      if (isCurrentOwner()) startingRef.current = false;
    }
  }, [beginStoredRequest, durableUserId, startPolling]);

  /** Repair a claim/receipt crash gap locally. Only Reconnect may replay its key. */
  const recoverImport = async (entry: ImportInboxEntry) => {
    const identityEpoch = identityEpochRef.current;
    const assertCurrentOwner = () => {
      if (!controllerMountedRef.current || identityEpoch !== identityEpochRef.current ||
          !durableUserId || entry.ownerId !== durableUserId || currentOwnerRef.current !== durableUserId) {
        throw new Error('Your account changed. Reopen this import in its original account.');
      }
    };
    assertCurrentOwner();
    if (!hasHydratedStoredJob || isPolling || isStarting || startingRef.current || canRetryStart) {
      throw new Error('Reconnect or finish the current import before recovering another.');
    }
    if (entry.state === 'accepted' || !(entry.submissionClaimed || entry.state === 'submitting') ||
        entry.capture.kind !== 'url') throw new Error('This import is not awaiting confirmation.');
    startingRef.current = true;
    const storedJob: StoredExtractionJob = {
      userId: entry.ownerId!, jobId: entry.jobId ?? null, idempotencyKey: `share:${entry.id}`,
      startTime: entry.createdAt, request: { kind: 'extract', payload: importInboxRequest(entry) },
    };
    try {
      // Unlike a confirmed server job, this pointer must be durable before the
      // controller offers Reconnect. The claimed inbox remains the fallback.
      await AsyncStorage.setItem(activeJobKey(storedJob.userId), JSON.stringify(storedJob));
      assertCurrentOwner();
      stopPollingTimers();
      currentJobIdRef.current = null;
      setJobId(null);
      setJobStatus(null);
      setJobKind('extract');
      setRequestKey(storedJob.idempotencyKey);
      setConnectionNotice(null);
      if (storedJob.jobId) {
        setCanRetryStart(false);
        setTerminalState(null);
        setError(null);
        startPolling(storedJob.jobId, storedJob.startTime);
      } else {
        setCanRetryStart(true);
        setTerminalState('failed');
        setError('The app did not receive the job confirmation. Reconnect to safely check the same request.');
      }
    } finally {
      if (identityEpoch === identityEpochRef.current && currentOwnerRef.current === durableUserId) startingRef.current = false;
    }
  };

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasActive = appStateRef.current === 'active';
      appStateRef.current = nextState;

      if (nextState === 'active' && !wasActive) {
        if (currentJobIdRef.current && currentStartTimeRef.current) {
          startPolling(currentJobIdRef.current, currentStartTimeRef.current);
        }
      } else if (nextState !== 'active' && wasActive) {
        // The durable server worker continues; pause network/timer work locally.
        stopPollingTimers(false);
      }
    });
    return () => subscription.remove();
  }, [startPolling, stopPollingTimers]);

  useEffect(() => {
    identityEpochRef.current += 1;
    startingRef.current = false;
    setHasHydratedStoredJob(false);
    stopPollingTimers();
    currentJobIdRef.current = null;
    currentStartTimeRef.current = null;
    setJobId(null);
    setJobStatus(null);
    setRequestKey(null);
    setIsStarting(false);
    setError(null);
    setConnectionNotice(null);
    setTerminalState(null);
    setCanRetryStart(false);
    setStartTime(null);
    setElapsedTime(0);

    if (!isAuthLoaded || !clerkUserId || !durableUserId) return;

    let cancelled = false;
    const load = async () => {
      const durableKey = activeJobKey(durableUserId);
      let loadedKey = durableKey;
      try {
        // The legacy entry was not account-scoped and cannot be resumed safely.
        await AsyncStorage.removeItem(LEGACY_ACTIVE_JOB_KEY);
        let raw = await AsyncStorage.getItem(durableKey);
        if (!raw && clerkUserId !== durableUserId) {
          const clerkKey = activeJobKey(clerkUserId);
          loadedKey = clerkKey;
          const clerkScopedRaw = await AsyncStorage.getItem(clerkKey);
          if (clerkScopedRaw && !cancelled) {
            const clerkScopedJob = JSON.parse(clerkScopedRaw) as StoredExtractionJob;
            if (clerkScopedJob.userId === clerkUserId) {
              const migratedJob = { ...clerkScopedJob, userId: durableUserId };
              const migratedRaw = JSON.stringify(migratedJob);
              try {
                await AsyncStorage.setItem(durableKey, migratedRaw);
                await AsyncStorage.removeItem(clerkKey).catch(() => undefined);
              } catch {
                // Keep the only durable pointer under the current auth subject.
                // The verified in-memory copy can still resume this session.
              }
              raw = migratedRaw;
            } else {
              await AsyncStorage.removeItem(clerkKey);
            }
          }
        }
        if (!raw || cancelled) return;
        const storedJob = JSON.parse(raw) as StoredExtractionJob;
        if (
          storedJob.userId !== durableUserId ||
          Date.now() - storedJob.startTime > MAX_STORED_JOB_AGE_MS
        ) {
          await AsyncStorage.removeItem(loadedKey);
          if (loadedKey !== durableKey) {
            await AsyncStorage.removeItem(durableKey);
          }
          return;
        }

        setJobKind(storedJob.request.kind);
        setRequestKey(storedJob.idempotencyKey);
        if (storedJob.jobId) {
          startPolling(storedJob.jobId, storedJob.startTime);
        } else {
          setCanRetryStart(true);
          setTerminalState('failed');
          setError('The app did not receive the job confirmation. Reconnect to safely check the same request.');
        }
      } catch {
        // A malformed/stale local entry must never block a new extraction.
        await AsyncStorage.removeItem(loadedKey);
      } finally {
        if (!cancelled) setHasHydratedStoredJob(true);
      }
    };
    void load();

    return () => {
      cancelled = true;
      stopPollingTimers(false);
    };
  }, [clerkUserId, durableUserId, isAuthLoaded, startPolling, stopPollingTimers]);

  useEffect(() => {
    if (!hasHydratedStoredJob || currentJobIdRef.current || isStarting) return;
    const activeJob = activeJobsQuery.data?.[0];
    if (activeJob) restoreJob(activeJob);
  }, [activeJobsQuery.data, hasHydratedStoredJob, isStarting, restoreJob]);

  const startExtraction = async (request: ExtractRequest, idempotencyKey?: string) => {
    if (canRetryStart) throw new Error('Reconnect to confirm the pending import before starting another.');
    if (!controllerMountedRef.current || currentOwnerRef.current !== durableUserId) {
      throw new Error('Your account changed. Please reopen the import in its original account.');
    }
    if (!durableUserId) {
      throw new Error(clerkUserId
        ? 'Please wait while we verify your recipe library, then try again.'
        : 'Please sign in before importing a recipe.');
    }
    if (!hasHydratedStoredJob) {
      throw new Error('Please wait while we prepare your recent imports, then try again.');
    }
    if (isPolling || isStarting || startingRef.current) throw new Error('An import is already running.');
    startingRef.current = true;
    const identityEpoch = identityEpochRef.current;

    const storedJob: StoredExtractionJob = {
      userId: durableUserId,
      jobId: null,
      idempotencyKey: idempotencyKey ?? createIdempotencyKey('extract'),
      startTime: Date.now(),
      request: { kind: 'extract', payload: request },
    };
    try {
      await saveActiveJob(storedJob);
      return await beginStoredRequest(storedJob, identityEpoch);
    } finally {
      if (identityEpoch === identityEpochRef.current && currentOwnerRef.current === storedJob.userId) startingRef.current = false;
    }
  };

  const startReExtraction = async (recipeId: string, location = 'Guam') => {
    if (canRetryStart) throw new Error('Reconnect to confirm the pending import before starting another.');
    if (!controllerMountedRef.current || currentOwnerRef.current !== durableUserId) {
      throw new Error('Your account changed. Please reopen the import in its original account.');
    }
    if (!durableUserId) {
      throw new Error(clerkUserId
        ? 'Please wait while we verify your recipe library, then try again.'
        : 'Please sign in before importing a recipe again.');
    }
    if (!hasHydratedStoredJob) {
      throw new Error('Please wait while we prepare your recent imports, then try again.');
    }
    if (isPolling || isStarting || startingRef.current) throw new Error('Another import is already running.');
    startingRef.current = true;
    const identityEpoch = identityEpochRef.current;

    const storedJob: StoredExtractionJob = {
      userId: durableUserId,
      jobId: null,
      idempotencyKey: createIdempotencyKey('reextract'),
      startTime: Date.now(),
      request: { kind: 'reextract', recipeId, location },
    };
    try {
      await saveActiveJob(storedJob);
      return await beginStoredRequest(storedJob, identityEpoch);
    } finally {
      if (identityEpoch === identityEpochRef.current && currentOwnerRef.current === storedJob.userId) startingRef.current = false;
    }
  };

  const reset = async () => {
    if (canRetryStart && !jobId) throw new Error('Reconnect to find this import before dismissing it.');
    if (!controllerMountedRef.current || currentOwnerRef.current !== durableUserId) return;
    const resetJobId = currentJobIdRef.current;
    stopPollingTimers();
    currentJobIdRef.current = null;
    currentStartTimeRef.current = null;
    setJobId(null);
    setJobStatus(null);
    setRequestKey(null);
    setIsStarting(false);
    setError(null);
    setConnectionNotice(null);
    setTerminalState(null);
    setCanRetryStart(false);
    setStartTime(null);
    setElapsedTime(0);
    await clearActiveJob();
    if (durableUserId) {
      queryClient.setQueryData<JobStatus[]>(extractionJobKeys.active(durableUserId),
        (jobs) => jobs?.filter((job) => job.id !== resetJobId));
    }
    queryClient.invalidateQueries({ queryKey: extractionJobKeys.all });
  };

  const cancel = async (targetJobId: string | null = jobId) => {
    const identityEpoch = identityEpochRef.current;
    if (!controllerMountedRef.current || !durableUserId || currentOwnerRef.current !== durableUserId) {
      throw new Error('Your account changed. Reopen this import in its original account.');
    }
    if (!targetJobId) throw new Error('Reconnect to find this import before cancelling it.');
    await api.cancelJob(targetJobId);
    if (identityEpoch !== identityEpochRef.current || currentOwnerRef.current !== durableUserId) return;
    // A different attempt at the same URL, or the current display, may have changed
    // while DELETE was pending. Only retire the exact acknowledged job.
    queryClient.setQueriesData<JobStatus[]>({ queryKey: extractionJobKeys.all,
      predicate: (query) => query.queryKey[2] === durableUserId,
    }, (jobs) => jobs?.filter((job) => job.id !== targetJobId));
    if (currentJobIdRef.current === targetJobId) await reset();
    else queryClient.invalidateQueries({ queryKey: extractionJobKeys.all });
  };

  const saveSourceDraft = async () => {
    const identityEpoch = identityEpochRef.current;
    const assertCurrentOwner = () => {
      if (!controllerMountedRef.current || identityEpoch !== identityEpochRef.current || currentOwnerRef.current !== durableUserId) {
        throw new Error('Your account changed. Please reopen the import in its original account.');
      }
    };
    assertCurrentOwner();
    if (!jobId || !jobStatus?.can_save_draft) {
      throw new Error('This source is not available to save as a draft.');
    }
    try {
      const result = await api.saveFailedExtractionDraft(jobId);
      assertCurrentOwner();
      invalidateCompletedRecipe(result.recipe_id);
      await clearActiveJob();
      assertCurrentOwner();
      setError(null);
      setTerminalState(null);
      return result.recipe_id;
    } catch (saveError: unknown) {
      throw new Error(getApiErrorMessage(saveError, 'We could not save this source as a draft.'));
    }
  };

  const sourceUrl = jobStatus?.url || '';
  const isWebsiteExtraction = Boolean(sourceUrl) && (
    !sourceUrl.toLowerCase().includes('tiktok.com') &&
    !sourceUrl.toLowerCase().includes('youtube.com') &&
    !sourceUrl.toLowerCase().includes('youtu.be') &&
    !sourceUrl.toLowerCase().includes('instagram.com')
  );
  const resolvedTerminalState = jobStatus?.status === 'failed' ||
    jobStatus?.status === 'cancelled' || jobStatus?.status === 'expired'
    ? jobStatus.status
    : terminalState;

  return {
    jobId,
    jobStatus,
    jobKind,
    requestKey,
    isPolling,
    isStarting,
    isReady: Boolean(clerkUserId && identity.isSuccess && hasHydratedStoredJob),
    isPreparing: Boolean(
      clerkUserId && (identity.isPending || (identity.isSuccess && !hasHydratedStoredJob)),
    ),
    error,
    connectionNotice,
    canRetryStart,
    elapsedTime,
    isExtracting: isPolling || isStarting,
    isComplete: jobStatus?.status === 'completed',
    isFailed: Boolean(resolvedTerminalState),
    terminalStatus: resolvedTerminalState,
    isRetrying: jobStatus?.current_step === 'retrying' || Boolean(jobStatus?.next_attempt_at),
    recipeId: jobStatus?.recipe_id,
    progress: jobStatus?.progress || 0,
    currentStep: jobStatus?.current_step || '',
    message: jobStatus?.message || '',
    nextAttemptAt: jobStatus?.next_attempt_at || null,
    attemptCount: jobStatus?.attempt_count || 0,
    maxAttempts: jobStatus?.max_attempts || 0,
    sourceUrl,
    sourceLocation: jobStatus?.location || null,
    sourceNotes: jobStatus?.notes || '',
    requestedIsPublic: jobStatus?.requested_is_public || false,
    isWebsiteExtraction,
    lowConfidence: jobStatus?.low_confidence || false,
    confidenceWarning: jobStatus?.confidence_warning || null,
    canSaveDraft: jobStatus?.can_save_draft || false,
    reviewState: jobStatus?.review_state || null,
    reviewSummary: jobStatus?.review_summary || null,
    restoreJob,
    startExtraction,
    startReExtraction,
    retryPendingStart,
    recoverImport,
    saveSourceDraft,
    reset,
    cancel,
  };
}

/**
 * Delete a recipe with optimistic update
 */
export function useDeleteRecipe() {
  const queryClient = useQueryClient();
  const { userId } = useAuth();
  const captured = useMemo(() => ({ userId }), [userId]);
  const identity = useRef<typeof captured | null>(null);
  useLayoutEffect(() => {
    identity.current = captured;
    return () => { if (identity.current === captured) identity.current = null; };
  }, [captured]);

  const freeze = (id: string) => {
    const current = () => !!userId && identity.current === captured;
    const authScope = api.getAuthScope();
    const authority = recipeScope();
    const admitted = current() && authScope.userId === userId;
    const authorized = () => admitted && api.getAuthScope() === authScope;
    const guard = () => {
      if (!authorized()) throw new Error('Account changed; reopen your library.');
    };
    return { id, current, guard, authorized };
  };
  const mutation = useMutation({
    mutationFn: ({ id, guard }: ReturnType<typeof freeze>) => api.deleteRecipe(id, guard),
    
    // Optimistic update - remove immediately from UI
    onMutate: async ({ id: deletedId, current, guard, authorized }) => {
      guard();
      // Cancel any outgoing refetches for both My Recipes and Discover
      await queryClient.cancelQueries({ queryKey: recipeKeys.all });
      await queryClient.cancelQueries({ queryKey: recipeKeys.discover() });
      await queryClient.cancelQueries({ queryKey: recipeKeys.saved() });
      guard();
      
      // Snapshot previous data for rollback
      const previousRecipeQueries = queryClient.getQueriesData({ queryKey: recipeKeys.all });
      const previousDiscoverQueries = queryClient.getQueriesData({ queryKey: recipeKeys.discover() });
      const previousSavedQueries = queryClient.getQueriesData({ queryKey: recipeKeys.saved() });
      
      // Helper function to remove recipe from paginated data
      const removeFromPages = (old: unknown) => removeDeletedRecipeFromCache(old, deletedId);
      
      // Optimistically remove from My Recipes queries
      queryClient.setQueriesData(
        { queryKey: recipeKeys.all },
        removeFromPages
      );
      
      // Optimistically remove from Discover queries
      queryClient.setQueriesData(
        { queryKey: recipeKeys.discover() },
        removeFromPages
      );
      queryClient.setQueriesData({ queryKey: recipeKeys.saved() }, removeFromPages);
      
      return { previousRecipeQueries, previousDiscoverQueries, previousSavedQueries, current, authorized };
    },
    
    // On error, roll back both
    onError: (err, deletedId, context) => {
      if (!context?.authorized()) return;
      if (context?.previousRecipeQueries) {
        context.previousRecipeQueries.forEach(([queryKey, data]) => {
          queryClient.setQueryData(queryKey, data);
        });
      }
      if (context?.previousDiscoverQueries) {
        context.previousDiscoverQueries.forEach(([queryKey, data]) => {
          queryClient.setQueryData(queryKey, data);
        });
      }
      context.previousSavedQueries.forEach(([queryKey, data]) => queryClient.setQueryData(queryKey, data));
    },
    
    onSuccess: (_, { id: deletedId }, context) => {
      if (!context?.current()) return;
      // Remove detail from cache
      queryClient.removeQueries({ queryKey: recipeKeys.detail(deletedId) });
      queryClient.removeQueries({ predicate: (query) => {
        const [root, kind, id] = query.queryKey;
        return (['recipe', 'recipe-original', 'recipeNotes', 'recipeSaved'].includes(String(root)) && kind === deletedId)
          || (root === 'recipeVersions' && id === deletedId);
      } });
      // Invalidate counts to get accurate numbers (both My Recipes and Discover)
      queryClient.invalidateQueries({ queryKey: recipeKeys.count() });
      queryClient.invalidateQueries({ queryKey: recipeKeys.discoverCount() });
    },
    
    onSettled: (_, __, ___, context) => {
      if (!context) return;
      // The API deletes these relationships, including when its acknowledgement is lost.
      for (const queryKey of [recipeKeys.all, recipeKeys.discover(), recipeKeys.saved(),
        ['savedRecipesCount'], ['collections'], ['meal-plans'], ['extractionJobs']]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
  type Options = MutateOptions<Awaited<ReturnType<typeof api.deleteRecipe>>, Error, string,
    Parameters<NonNullable<NonNullable<Parameters<typeof mutation.mutate>[1]>['onSuccess']>>[2]>;
  // Keep callers' string IDs while each request owns a frozen account guard.
  const callbacks = (options?: Options): Parameters<typeof mutation.mutate>[1] => options && ({
    onSuccess: (data, intent, context, mutationContext) => { if (intent.current()) options.onSuccess?.(data, intent.id, context, mutationContext); },
    onError: (error, intent, context, mutationContext) => { if (intent.current()) options.onError?.(error, intent.id, context, mutationContext); },
    onSettled: (data, error, intent, context, mutationContext) => { if (intent.current()) options.onSettled?.(data, error, intent.id, context, mutationContext); },
  });
  return { ...mutation, variables: mutation.variables?.id,
    mutate: (id: string, options?: Options) => mutation.mutate(freeze(id), callbacks(options)),
    mutateAsync: (id: string, options?: Options) => mutation.mutateAsync(freeze(id), callbacks(options)),
  };
}

/**
 * Re-extract a recipe from its source URL
 */
export function useReExtractRecipe() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, location = "Guam" }: { id: string; location?: string }) =>
      api.reExtractRecipe(id, location),
    onSuccess: (updatedRecipe) => {
      // Update the detail cache
      queryClient.setQueryData(recipeKeys.detail(updatedRecipe.id), updatedRecipe);
      // Invalidate lists to show updated data
      queryClient.invalidateQueries({ queryKey: recipeKeys.lists() });
      queryClient.invalidateQueries({ queryKey: recipeKeys.discover() });
    },
  });
}

/**
 * Update a recipe
 */
export function useUpdateRecipe() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      update,
    }: {
      id: string;
      update: { title?: string; servings?: number; notes?: string; tags?: string[] };
    }) => api.updateRecipe(id, update),
    onSuccess: (data, { id }) => {
      // Update cache with new data
      queryClient.setQueryData(recipeKeys.detail(id), data);
      // Invalidate lists (title might have changed)
      queryClient.invalidateQueries({ queryKey: recipeKeys.lists() });
      queryClient.invalidateQueries({ queryKey: recipeKeys.recent() });
    },
  });
}

/**
 * Check for duplicate recipe
 */
export function useCheckDuplicate() {
  return useMutation({
    mutationFn: (url: string) => api.checkDuplicate(url),
  });
}

// ============================================================
// Discover (Public Recipes) Hooks
// ============================================================

export type DiscoverSort = 'recent' | 'random' | 'popular';

/**
 * Fetch public recipes with infinite scroll pagination
 */
export function useInfiniteDiscoverRecipes(
  sourceType?: string, 
  enabled = true,
  sort: DiscoverSort = 'recent',
  mealType?: string
) {
  return useInfiniteQuery({
    queryKey: recipeKeys.discoverFeed(sourceType, sort, mealType),
    queryFn: ({ pageParam = 0 }) => api.getPublicRecipes(PAGE_SIZE, pageParam, sourceType, sort, undefined, mealType),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Helper hook that flattens discover results into a single array
 */
export function useDiscoverRecipes(
  sourceType?: string, 
  enabled = true,
  sort: DiscoverSort = 'recent',
  mealType?: string
) {
  const query = useInfiniteDiscoverRecipes(sourceType, enabled, sort, mealType);
  
  const recipes = useMemo(() => {
    if (!query.data?.pages) return [];
    const allItems = query.data.pages.flatMap(page => page.items);
    // Deduplicate by ID (needed for random sort where items may repeat across pages)
    const seen = new Set<string>();
    return allItems.filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [query.data?.pages]);
  
  const total = query.data?.pages[0]?.total ?? 0;
  
  return {
    ...query,
    recipes,
    total,
    hasMore: query.hasNextPage,
  };
}

/**
 * Search and filter public recipes with infinite scroll
 */
export function useInfiniteSearchPublicRecipes(filters: SearchFilters, enabled = true) {
  const normalizedFilters = {
    ...filters,
    query: normalizeDiscoverSearchQuery(filters.query),
  };
  const { query, sourceType, timeFilter, tags, extractorId, mealType } = normalizedFilters;
  const hasFilters = hasDiscoverSearchRequestFilters(normalizedFilters);
  
  return useInfiniteQuery({
    queryKey: recipeKeys.discoverInfiniteSearch(normalizedFilters),
    queryFn: ({ pageParam = 0, signal }) =>
      api.searchPublicRecipes(query || '', PAGE_SIZE, pageParam, sourceType, timeFilter, tags, extractorId, mealType, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled: enabled && hasFilters,
    staleTime: 30_000,
  });
}

/**
 * Helper hook that flattens public search results into a single array
 */
export function useSearchPublicRecipes(filters: SearchFilters, enabled = true) {
  const query = normalizeDiscoverSearchQuery(filters.query);
  const { sourceType, timeFilter, tags, extractorId, mealType } = filters;
  const hasFilters = hasDiscoverSearchRequestFilters({
    query,
    sourceType,
    timeFilter,
    tags,
    extractorId,
    mealType,
  });
  
  const infiniteQuery = useInfiniteSearchPublicRecipes(filters, enabled);
  
  const recipes = useMemo(() => {
    if (!infiniteQuery.data?.pages) return [];
    const allItems = infiniteQuery.data.pages.flatMap(page => page.items);
    // Deduplicate by ID
    const seen = new Set<string>();
    return allItems.filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [infiniteQuery.data?.pages]);
  
  const total = infiniteQuery.data?.pages[0]?.total ?? 0;
  
  return {
    ...infiniteQuery,
    data: hasFilters ? recipes : undefined, // Keep existing behavior for backward compat
    recipes,
    total,
    hasMore: infiniteQuery.hasNextPage,
  };
}

/**
 * Get public recipe count with optional source filter
 */
export function usePublicRecipeCount(sourceType?: string, enabled = true) {
  return useQuery({
    queryKey: recipeKeys.discoverCount(sourceType),
    queryFn: () => api.getPublicRecipeCount(sourceType),
    enabled,
  });
}

export const SURPRISE_MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'] as const;
export type SurpriseMealType = (typeof SURPRISE_MEAL_TYPES)[number];

/**
 * Determine which Surprise meal kinds actually have recipes in the chosen pool,
 * reusing already-loaded recipes when possible and probing only unconfirmed kinds.
 */
export function useAvailableMealTypes(
  scope: 'public' | 'library',
  sourceType: string | undefined,
  loadedRecipes: readonly RecipeListItem[],
  allLoaded: boolean,
  enabled = true,
) {
  const knownFromLoaded = useMemo(() => {
    if (scope !== 'public') return new Set<SurpriseMealType>();
    const found = new Set<SurpriseMealType>();
    for (const recipe of loadedRecipes) {
      if (sourceType && recipe.source_type !== sourceType) continue;
      for (const kind of recipe.meal_types ?? []) {
        if ((SURPRISE_MEAL_TYPES as readonly string[]).includes(kind)) {
          found.add(kind as SurpriseMealType);
        }
      }
    }
    return found;
  }, [scope, sourceType, loadedRecipes]);

  return useQuery<SurpriseMealType[]>({
    queryKey: recipeKeys.availableMealTypes(scope, sourceType),
    queryFn: async ({ signal }) => {
      if (scope === 'public' && allLoaded) {
        return SURPRISE_MEAL_TYPES.filter((kind) => knownFromLoaded.has(kind));
      }
      const missing = SURPRISE_MEAL_TYPES.filter((kind) => !knownFromLoaded.has(kind));
      const confirmed = new Set<SurpriseMealType>(knownFromLoaded);
      const checks = await Promise.all(
        missing.map(async (kind) => {
          const result = scope === 'library'
            ? await api.searchRecipes('', 1, 0, sourceType, undefined, undefined, signal, 'all', kind)
            : await api.searchPublicRecipes('', 1, 0, sourceType, undefined, undefined, undefined, kind, signal);
          return { kind, hasAny: result.total > 0 || result.items.length > 0 };
        }),
      );
      for (const check of checks) {
        if (check.hasAny) confirmed.add(check.kind);
      }
      return SURPRISE_MEAL_TYPES.filter((kind) => confirmed.has(kind));
    },
    enabled,
    staleTime: 60_000,
  });
}

/**
 * Get popular tags for user's recipes or all public recipes
 */
export function usePopularTags(scope: 'user' | 'public' = 'user', enabled = true) {
  return useQuery({
    queryKey: recipeKeys.popularTags(scope),
    queryFn: () => api.getPopularTags(scope),
    enabled,
  });
}

/**
 * Get top contributors (users with most public recipes)
 */
export type Contributor = {
  user_id: string;
  contributor_id?: string;
  display_name: string;
  recipe_count: number;
};

export function useTopContributors(enabled = true) {
  return useQuery<Contributor[]>({
    queryKey: recipeKeys.topContributors(),
    queryFn: () => api.getTopContributors(),
    enabled,
    staleTime: 15_000, // Cache for 15 seconds - keeps counts fresh
    refetchOnMount: 'always', // Always refetch when component mounts
    refetchOnWindowFocus: true, // Refetch when app comes to foreground
  });
}

export function useAllContributors(enabled = true) {
  return useQuery<Contributor[]>({
    queryKey: ['allContributors'],
    queryFn: () => api.getAllContributors(),
    enabled,
    staleTime: 15_000, // Cache for 15 seconds - keeps counts fresh
    refetchOnMount: 'always', // Always refetch when component mounts
    refetchOnWindowFocus: true, // Refetch when app comes to foreground
  });
}

/**
 * Fetch similar recipes based on tags
 */
export function useSimilarRecipes(recipeId: string | undefined, enabled = true) {
  return useQuery<RecipeListItem[]>({
    queryKey: ['similarRecipes', recipeId],
    queryFn: () => api.getSimilarRecipes(recipeId!),
    enabled: enabled && !!recipeId,
    staleTime: 5 * 60_000, // Cache for 5 minutes
  });
}

/**
 * Toggle recipe sharing (public/private) with optimistic update
 */
export function useToggleRecipeSharing() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, isPublic }: { id: string; isPublic: boolean }) => api.setRecipeSharing(id, isPublic),
    // Optimistic update - toggle immediately in UI
    onMutate: async ({ id, isPublic }) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({ queryKey: recipeKeys.detail(id) });

      // Snapshot the previous value
      const previousRecipe = queryClient.getQueryData(recipeKeys.detail(id));

      // Optimistically update the recipe detail
      queryClient.setQueryData(recipeKeys.detail(id), (old: any) => {
        if (!old) return old;
        return { ...old, is_public: isPublic };
      });

      // Return context with the snapshotted value
      return { previousRecipe };
    },
    onError: (err, { id }, context) => {
      // Rollback on error
      if (context?.previousRecipe) {
        queryClient.setQueryData(recipeKeys.detail(id), context.previousRecipe);
      }
    },
    onSettled: (data, error, { id }) => {
      invalidateCreatedRecipeQueries(queryClient, id);
    },
  });
}

// ============================================================
// Saved/Bookmarked Recipes
// ============================================================

/**
 * Fetch saved recipes with infinite scroll
 */
export function useInfiniteSavedRecipes(enabled = true) {
  return useInfiniteQuery({
    queryKey: recipeKeys.savedInfinite(),
    queryFn: ({ pageParam = 0 }) => api.getSavedRecipes(PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Helper hook that flattens saved recipes into a single array
 */
export function useSavedRecipes(enabled = true) {
  const query = useInfiniteSavedRecipes(enabled);
  
  const recipes = useMemo(() => {
    if (!query.data?.pages) return [];
    return query.data.pages.flatMap(page => page.items);
  }, [query.data?.pages]);
  
  const total = query.data?.pages[0]?.total ?? 0;
  
  return {
    ...query,
    recipes,
    total,
    hasMore: query.hasNextPage,
  };
}

/**
 * Get saved recipes count
 */
export function useSavedRecipesCount() {
  return useQuery({
    queryKey: ['savedRecipesCount'],
    queryFn: () => api.getSavedRecipesCount(),
  });
}

/**
 * Check if a specific recipe is saved
 */
export function useIsRecipeSaved(recipeId: string, enabled = true) {
  const { isLoaded, userId } = useAuth();
  return useQuery({
    queryKey: scopedRecipeKey(['recipeSaved', recipeId]),
    queryFn: () => api.checkRecipeSaved(recipeId),
    enabled: isLoaded && !!userId && !!recipeId && enabled,
  });
}

/** Save state and completion feedback follow the server, including after an ambiguous failure. */
function useConfirmedRecipeSave(saved: boolean) {
  const creationScope = recipeScope();
  const queryClient = useQueryClient();
  const { userId: subject } = useAuth();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const currentSubject = useRef(subject);
  currentSubject.current = subject;

  // Freeze before React Query can yield in onMutate. Retry reuses this exact lease.
  const freeze = (id: string, extraGuard?: () => void) => {
    const authScope = api.getAuthScope();
    const authority = creationScope;
    assertRecipeScope(authority);
    const initiatingSubject = subject;
    const ownerId = queryClient.getQueryData<{ id: string }>(currentUserIdentityKey(subject))?.id;
    const current = () => {
      try {
        assertRecipeScope(authority);
        extraGuard?.();
        return Boolean(initiatingSubject) && currentSubject.current === initiatingSubject
          && api.getAuthScope() === authScope
          && (!ownerId || queryClient.getQueryData<{ id: string }>(currentUserIdentityKey(initiatingSubject))?.id === ownerId);
      } catch { return false; }
    };
    const guard = () => { if (!current()) throw new CaptureAccountChangedError(); };
    return { id, current, guard };
  };
  const mutation = useMutation({
    mutationFn: ({ id, guard }: ReturnType<typeof freeze>) => { guard(); return saved ? api.saveRecipe(id, guard) : api.unsaveRecipe(id, guard); },
    onMutate: async (intent) => {
      intent.guard();
      await Promise.all([
        queryClient.cancelQueries({ queryKey: recipeKeys.discover() }),
        queryClient.cancelQueries({ queryKey: scopedRecipeKey(['recipeSaved', intent.id]), exact: true }),
      ]);
      intent.guard();
    },
    onSuccess: async (data, intent) => {
      if (!intent.current()) return;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: recipeKeys.discover() }),
        queryClient.cancelQueries({ queryKey: scopedRecipeKey(['recipeSaved', intent.id]), exact: true }),
      ]);
      if (!intent.current()) return;
      queryClient.setQueryData(scopedRecipeKey(['recipeSaved', intent.id]), { is_saved: data.saved });
      setDiscoverSavedState(queryClient, intent.id, data.saved);
      if (mounted.current && data.saved === saved) haptics.success();
    },
    onError: async (_error, intent) => {
      if (!intent.current()) return;
      try { await reconcileSavedStateAfterError(queryClient, intent.id, intent.guard, () => api.checkRecipeSaved(intent.id, intent.guard)); } catch { /* Retry remains available when reconciliation is offline. */ }
      if (!mounted.current || !intent.current()) return;
      showToast({
        message: saved ? "Couldn't save. Try again" : "Couldn't remove. Try again",
        tone: 'error', actionLabel: 'Retry',
        onAction: () => { if (mounted.current && intent.current()) mutation.mutate(intent); },
      });
    },
    onSettled: (data, _error, intent) => {
      if (!intent.current()) return;
      for (const queryKey of [recipeKeys.plannerSearch(), recipeKeys.saved(), ['savedRecipesCount'], recipeKeys.discover(), scopedRecipeKey(['recipeSaved', intent.id]), ...(data ? [recipeKeys.all] : [])]) {
        void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      }

    },
  });
  type Options = MutateOptions<Awaited<ReturnType<typeof api.saveRecipe>>, Error, string, void>;
  const callbacks = (options?: Options): Parameters<typeof mutation.mutate>[1] => options && ({
    onSuccess: (data, intent, context, mutationContext) => { if (intent.current()) options.onSuccess?.(data, intent.id, context, mutationContext); },
    onError: (error, intent, context, mutationContext) => { if (intent.current()) options.onError?.(error, intent.id, context, mutationContext); },
    onSettled: (data, error, intent, context, mutationContext) => { if (intent.current()) options.onSettled?.(data, error, intent.id, context, mutationContext); },
  });
  return { ...mutation, variables: mutation.variables?.id,
    mutate: (id: string, options?: Options, guard?: () => void) => { if (creationScope === recipeScope()) mutation.mutate(freeze(id, guard), callbacks(options)); },
    mutateAsync: async (id: string, options?: Options, guard?: () => void) => mutation.mutateAsync(freeze(id, guard), callbacks(options)),
  };
}

export function useSaveRecipe() {
  return useConfirmedRecipeSave(true);
}

export function useUnsaveRecipe() {
  return useConfirmedRecipeSave(false);
}

// ============================================================
// Captured Recipe Saving
// ============================================================

export function useSaveCapturedRecipe() {
  const queryClient = useQueryClient();
  const { userId: subject } = useAuth();
  const identity = useCurrentUserIdentity();
  const ownerId = identity.data?.id;
  const current = useRef({ ownerId, subject, mounted: true });
  current.current = { ...current.current, ownerId, subject };
  useEffect(() => {
    current.current.mounted = true;
    return () => { current.current.mounted = false; };
  }, []);
  return useMutation({
    mutationFn: (params: Omit<CapturedRecipeSaveInput, 'is_public'> & { is_public?: boolean }) => {
      const expectedOwner = params.expected_owner_id ?? ownerId;
      const expectedSubject = subject;
      const guard = () => {
        if (!expectedOwner || !current.current.mounted || current.current.ownerId !== expectedOwner || current.current.subject !== expectedSubject) {
          throw new CaptureAccountChangedError();
        }
        params.requestGuard?.();
      };
      guard();
      return api.saveCapturedRecipe({ ...params, requestGuard: guard });
    },
    onSuccess: (data) => {
      invalidateCreatedRecipeQueries(queryClient, data.id);
      queryClient.invalidateQueries({ queryKey: ['myRecipes'] });
    },
  });
}

// ============================================================
// Client-Side Filtering Utilities
// ============================================================

/**
 * Parse time string to minutes for comparison
 * Examples: "30 minutes" -> 30, "1 hour" -> 60, "1 hour 30 minutes" -> 90
 */
function parseTimeToMinutes(timeStr: string | null): number | null {
  if (!timeStr) return null;
  
  let total = 0;
  const hourMatch = timeStr.match(/(\d+)\s*h(?:our)?s?/i);
  const minMatch = timeStr.match(/(\d+)\s*m(?:in(?:ute)?s?)?/i);
  
  if (hourMatch) total += parseInt(hourMatch[1]) * 60;
  if (minMatch) total += parseInt(minMatch[1]);
  
  // If no match, try to parse as just a number (assume minutes)
  if (!hourMatch && !minMatch) {
    const numMatch = timeStr.match(/(\d+)/);
    if (numMatch) total = parseInt(numMatch[1]);
  }
  
  return total > 0 ? total : null;
}

/**
 * Filter recipes client-side for instant UI feedback
 * This is used while the server request is in flight
 */
export function filterRecipesLocally(
  recipes: RecipeListItem[] | undefined,
  filters: SearchFilters
): RecipeListItem[] {
  if (!recipes) return [];
  
  const { query, sourceType, timeFilter, tags } = filters;
  
  return recipes.filter((recipe) => {
    // Source type filter
    if (sourceType && recipe.source_type !== sourceType) {
      return false;
    }
    
    // Time filter
    if (timeFilter) {
      const minutes = parseTimeToMinutes(recipe.total_time);
      if (minutes === null) {
        // If no time info, only include if filter is 'any' or not set
        if (timeFilter !== 'all') return false;
      } else {
        switch (timeFilter) {
          case 'quick': // Under 30 min
            if (minutes >= 30) return false;
            break;
          case 'medium': // 30-60 min
            if (minutes < 30 || minutes > 60) return false;
            break;
          case 'long': // Over 1 hour
            if (minutes <= 60) return false;
            break;
        }
      }
    }
    
    // Tag filter (recipe must have all selected tags)
    if (tags && tags.length > 0) {
      const recipeTags = recipe.tags.map(t => t.toLowerCase());
      const hasAllTags = tags.every(tag => 
        recipeTags.some(rt => rt.includes(tag.toLowerCase()))
      );
      if (!hasAllTags) return false;
    }
    
    // Search query filter
    if (query && query.trim()) {
      const searchLower = query.toLowerCase().trim();
      const titleMatch = recipe.title.toLowerCase().includes(searchLower);
      const tagMatch = recipe.tags.some(t => t.toLowerCase().includes(searchLower));
      if (!titleMatch && !tagMatch) return false;
    }
    
    return true;
  });
}

// ============================================================
// Personal Recipe Notes
// ============================================================

export const noteKeys = {
  all: ['recipeNotes'] as const,
  detail: (recipeId: string) => scopedRecipeKey([...noteKeys.all, recipeId]),
};

export const versionKeys = {
  all: ['recipeVersions'] as const,
  list: (recipeId: string) => scopedRecipeKey([...versionKeys.all, 'list', recipeId]),
  detail: (recipeId: string, versionId: string) => scopedRecipeKey([...versionKeys.all, 'detail', recipeId, versionId]),
  count: (recipeId: string) => scopedRecipeKey([...versionKeys.all, 'count', recipeId]),
};

/**
 * Fetch the current user's personal note for a recipe
 */
export function useRecipeNote(recipeId: string, enabled = true) {
  return useQuery({
    queryKey: noteKeys.detail(recipeId),
    queryFn: () => api.getRecipeNote(recipeId),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Update or create a personal note for a recipe
 */
export function useUpdateRecipeNote() {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: ({ recipeId, noteText }: { recipeId: string; noteText: string }) =>
      api.updateRecipeNote(recipeId, noteText),
    onSuccess: (data, { recipeId }) => {
      // Update the cache with the new note
      queryClient.setQueryData(noteKeys.detail(recipeId), data);
    },
  });
}

/**
 * Delete a personal note from a recipe
 */
export function useDeleteRecipeNote() {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: (recipeId: string) => api.deleteRecipeNote(recipeId),
    onSuccess: (_, recipeId) => {
      // Set the cache to null (no note)
      queryClient.setQueryData(noteKeys.detail(recipeId), null);
    },
  });
}

// ============================================================
// Recipe Version History
// ============================================================

/**
 * Fetch all versions of a recipe
 */
export function useRecipeVersions(recipeId: string, enabled = true) {
  return useQuery({
    queryKey: versionKeys.list(recipeId),
    queryFn: () => api.getRecipeVersions(recipeId),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Fetch details of a specific version
 */
export function useRecipeVersionDetail(recipeId: string, versionId: string, enabled = true) {
  return useQuery({
    queryKey: versionKeys.detail(recipeId, versionId),
    queryFn: () => api.getRecipeVersionDetail(recipeId, versionId),
    enabled: enabled && !!versionId,
    staleTime: 60_000,
  });
}

/**
 * Fetch version count for a recipe
 */
export function useRecipeVersionCount(recipeId: string, enabled = true) {
  return useQuery({
    queryKey: versionKeys.count(recipeId),
    queryFn: () => api.getRecipeVersionCount(recipeId),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Restore a recipe to a specific version
 */
export function useRestoreRecipeVersion() {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: ({ recipeId, versionId }: { recipeId: string; versionId: string }) =>
      api.restoreRecipeVersion(recipeId, versionId),
    onSuccess: (_, { recipeId }) => {
      // Invalidate recipe detail to get updated data
      queryClient.invalidateQueries({ queryKey: recipeKeys.detail(recipeId) });
      // Invalidate versions list (new version was created)
      queryClient.invalidateQueries({ queryKey: versionKeys.list(recipeId) });
      queryClient.invalidateQueries({ queryKey: versionKeys.count(recipeId) });
    },
  });
}
