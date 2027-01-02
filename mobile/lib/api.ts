import { ownerScopedApi } from './ownerScopedApi';
import { recipeScope, assertRecipeScope } from './recipeQueryScope';
import { offlineRecipes } from './offlineRecipes';
import { Platform } from 'react-native';
import { OriginalPagesRejectedError } from './captureSaveFailure';
/**
 * API client for the Recipe Extractor FastAPI backend.
 */

import type { QuantityEstimate, NutritionValues, SiteSuggestion } from '@/types/recipe';
import type { PantryMutationRequest, PantrySnapshot, PantryTransferLine } from '@/types/pantry';
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';
import { appendRecipeImage } from './imageMultipart';
import { captureError, captureMessage, addBreadcrumb } from './sentry';
import { API_BASE_URL, SHOW_DEVELOPER_TOOLS } from './apiConfig';
import { LINK_REQUEST_TIMEOUT_MS, timeoutSignal } from './requestTimeout';
import {
  Recipe,
  RecipeListItem,
  PaginatedRecipes,
  IngredientSearchResponse,
  ExtractRequest,
  ExtractResponse,
  JobStatus,
  Location,
  GroceryItem,
  GroceryItemCreate,
  GroceryCount,
  GroceryListInfo,
  GrocerySnapshot,
  GroceryMutationRequest,
  GroceryMutationResponse,
  GroceryWidgetCredential,
  GroceryInvite,
  InvitePreview,
  ChatMessage,
  ChatRequest,
  ChatResponse,
  Collection,
  CollectionRecipe,
  MealPlanEntry,
  MealPlanEntryCreate,
  PlanGroceryReview,
  DayMeals,
  WeekPlan,
  RecipeShareLinkStatus,
  RecipeShareLinkSummary,
  SharedRecipe,
} from '../types/recipe';
import type {
  AppealCreatePayload,
  BlockedContributor,
  ReportCreatePayload,
  SafetyReport,
  SafetyStatus,
} from '../types/communitySafety';
import type { PublishingDisclosureStatus } from './recipePublishing';
import type { DefaultVisibility, RecipeDefaults } from './recipeDefaults';
import {
  ChatStreamUnavailableError,
  type ChatDeltaHandler,
  isChatAbortError,
  parseRecipeRefs,
  streamChatRequest,
} from './chatStream';

// Token getter function type - will be set by the app
type TokenGetter = (options?: { skipCache: boolean }) => Promise<string | null>;
export const AUTH_TOKEN_MAX_ATTEMPTS = 2;
export const AUTH_TOKEN_RETRY_DELAY_MS = 500;
export const AUTH_TOKEN_TIMEOUT_MS = 5_000;
export type RequestGuard = () => void;
export type CaptureSourceType = 'photo' | 'text';
export type NutritionEstimateValues = Partial<Record<keyof NutritionValues, number>>;
export type NutritionEstimateResponse = {
  nutrition: NutritionEstimateValues;
  total: NutritionEstimateValues;
  servingBasis: 'recipe_servings' | 'whole_recipe';
  servingsUsed: number | null;
  assumptions: string[];
  model: string;
  calculated_at: string;
};
export type RecipeImageUpload = {
  uri: string;
  fileName?: string;
  mimeType?: string;
};
export type ImageInputClassification =
  | 'recipe_document'
  | 'multi_page_recipe'
  | 'dish_photo'
  | 'unreadable'
  | 'unsupported';
export type OCRExtractionResult = {
  success: boolean;
  recipe?: any;
  error?: string;
  error_code?: string;
  input_classification?: ImageInputClassification;
  model_used?: string;
  latency_seconds?: number;
};

type GuardedRequestConfig = AxiosRequestConfig & {
  requestGuard?: RequestGuard;
  retriedUnauthorized?: boolean;
  retryGuard?: RequestGuard;
};

/** Create a platform-neutral abort error for work that ends before fetch begins. */
function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

/** Wait for a promise while bounding its duration and honoring cancellation. */
function waitForTokenResult<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', handleAbort);
      callback();
    };
    const handleAbort = () => finish(() => reject(createAbortError()));
    const timeout = setTimeout(
      () => finish(() => reject(new Error('Token fetch timeout'))),
      AUTH_TOKEN_TIMEOUT_MS,
    );
    signal?.addEventListener('abort', handleAbort, { once: true });
    operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/** Delay between auth attempts without making a cancelled request wait. */
function waitForTokenRetry(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', handleAbort);
      callback();
    };
    const handleAbort = () => finish(() => reject(createAbortError()));
    const timeout = setTimeout(() => finish(resolve), AUTH_TOKEN_RETRY_DELAY_MS);
    signal?.addEventListener('abort', handleAbort, { once: true });
  });
}

/**
 * Extract a short, machine-readable error code from an API error body for
 * telemetry. Free-text messages and other body fields are deliberately dropped.
 */
export function getSafeApiErrorCode(data: unknown): string | undefined {
  const body = data as { code?: unknown; error_code?: unknown; detail?: unknown } | null | undefined;
  const detail = body?.detail as { code?: unknown } | null | undefined;
  const candidates = [
    body?.code,
    body?.error_code,
    detail && typeof detail === 'object' ? detail.code : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(candidate)) return candidate;
  }
  return undefined;
}

class ApiClient {
  private client: AxiosInstance;
  private getTokenFn: TokenGetter | null = null;
  private authScope: Readonly<{ userId: string | null; epoch: number }> = Object.freeze({ userId: null, epoch: 0 });

  constructor() {
    this.client = axios.create({
      baseURL: API_BASE_URL,
      timeout: 120000, // 2 minutes for extraction
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Add request interceptor for auth token - fetches fresh token each request
    this.client.interceptors.request.use(
      async (config) => {
        const guarded = config as GuardedRequestConfig;
        if (guarded.retriedUnauthorized) {
          guarded.retryGuard?.();
          return config;
        }
        if (config.url !== '/api/users/me/identity') {
          const scope = recipeScope();
          const previous = (config as GuardedRequestConfig).requestGuard;
          (config as GuardedRequestConfig).requestGuard = () => { assertRecipeScope(scope); previous?.(); };
        }
        const authScope = this.authScope;
        guarded.retryGuard = () => {
          guarded.requestGuard?.();
          if (authScope !== this.authScope) throw new Error('Authentication changed; reopen this request.');
        };
        if (this.getTokenFn) {
          const token = await this.getAuthTokenWithRetry(
            config.url || 'unknown',
            config.signal as AbortSignal | undefined,
            (config as GuardedRequestConfig).requestGuard,
          );
          if (token) {
            config.headers.Authorization = `Bearer ${token}`;
          }
        }
        (config as GuardedRequestConfig).requestGuard?.();
        return config;
      },
      (error) => Promise.reject(error)
    );

    // Add response interceptor for error handling and Sentry reporting
    this.client.interceptors.response.use(
      (response) => {
        (response.config as GuardedRequestConfig).requestGuard?.();
        // Add breadcrumb for successful API calls
        addBreadcrumb('api', `${response.config.method?.toUpperCase()} ${response.config.url}`, {
          status: response.status,
        }, 'info');
        return response;
      },
      async (error) => {
        const isCancelled = error?.code === 'ERR_CANCELED'
          || error?.name === 'CanceledError'
          || error?.name === 'AbortError'
          || error?.config?.signal?.aborted;
        if (isCancelled) return Promise.reject(error);
        const status = error.response?.status;
        const config = error.config as GuardedRequestConfig | undefined;
        if (status === 401 && config && !config.retriedUnauthorized && this.getTokenFn) {
          const fresh = await this.refreshRejectedToken(config.signal as AbortSignal | undefined, config.retryGuard);
          if (fresh) {
            config.retriedUnauthorized = true;
            config.headers!.Authorization = `Bearer ${fresh}`;
            return this.client.request(config);
          }
        }
        const isNetworkError = !error.response && error.message === 'Network Error';
        const isTimeout = error.code === 'ECONNABORTED' || error.message?.includes('timeout');
        const endpoint = error.config?.url || 'unknown';
        const method = error.config?.method?.toUpperCase() || 'UNKNOWN';
        
        // Add breadcrumb for all API errors (helps debug)
        addBreadcrumb('api', `${method} ${endpoint} failed`, {
          status,
          error: error.message,
          isNetworkError,
          isTimeout,
        }, 'error');
        
        // Report to Sentry based on error type
        if (isNetworkError) {
          // Network error - user might be offline, or backend unreachable
          captureMessage('API network error', 'warning', {
            tags: { endpoint, method },
            extra: { 
              message: error.message,
              hasTokenGetter: !!this.getTokenFn,
            },
          });
        } else if (isTimeout) {
          // Timeout - could indicate backend issues
          captureMessage('API request timeout', 'warning', {
            tags: { endpoint, method },
            extra: {
              timeout: error.config?.timeout,
            },
          });
        } else if (status === 401 && this.getTokenFn) {
          // 401 with a token = auth issue (token expired/invalid)
          captureMessage('Auth token rejected by server', 'warning', {
            tags: { endpoint, method },
            extra: { status },
          });
        } else if (status && status >= 500) {
          // Server errors - definitely want to track these
          // Never forward response bodies: they can contain user content.
          captureError(error, {
            tags: { endpoint, method, status: String(status) },
            extra: { status, errorCode: getSafeApiErrorCode(error.response?.data) },
          });
        } else if (status !== 401 && status !== 404) {
          // Other client errors (except 401/404 which are often expected)
          captureMessage(`API error: ${status}`, 'error', {
            tags: { endpoint, method },
            extra: { status, errorCode: getSafeApiErrorCode(error.response?.data) },
          });
        }
        
        // Console logging for development
        if (!isNetworkError && status !== 401 && __DEV__) {
          console.warn('API Error:', error.response?.data || error.message);
        }
        if (isNetworkError && __DEV__) {
          console.log('Network connection issue - API unreachable');
        }
        
        return Promise.reject(error);
      }
    );
  }

  /**
   * Set the token getter function.
   * This will be called on every request to get a fresh token.
   */
  setTokenGetter(getter: TokenGetter | null) {
    // A legacy caller supplies no account authority, including during sign-out.
    this.setAuthContext(getter, null);
  }

  /** Root-owned request authority survives route unmounts, but never an account boundary. */
  setAuthContext(getter: TokenGetter | null, userId: string | null) {
    if (userId !== this.authScope.userId) {
      this.authScope = Object.freeze({ userId, epoch: this.authScope.epoch + 1 });
    }
    this.getTokenFn = getter;
  }

  getAuthScope() {
    return this.authScope;
  }

  private recipeWriteGuard(requestGuard?: RequestGuard): RequestGuard {
    const authScope = this.authScope;
    const authority = recipeScope();
    const guard = () => {
      assertRecipeScope(authority);
      if (this.authScope !== authScope) throw new Error('Authentication changed; reopen this recipe.');
      requestGuard?.();
    };
    guard();
    return guard;
  }

  private async refreshRejectedToken(signal?: AbortSignal, guard?: RequestGuard) {
    guard?.();
    if (signal?.aborted) throw createAbortError();
    const fresh = await waitForTokenResult(this.getTokenFn?.({ skipCache: true }) ?? Promise.resolve(null), signal);
    guard?.();
    return fresh;
  }

  private async fetchWithAuthRetry(
    url: string,
    init: RequestInit,
    guard?: RequestGuard,
  ): Promise<Response> {
    const scope = this.authScope;
    const response = await fetch(url, init);
    if (response.status !== 401 || !this.getTokenFn) return response;
    const fresh = await this.refreshRejectedToken(init.signal ?? undefined, () => {
      if (scope !== this.authScope) throw new Error('Authentication changed; reopen this request.');
      guard?.();
    });
    if (!fresh) return response;
    await response.body?.cancel().catch(() => undefined);
    guard?.();
    if (scope !== this.authScope) throw new Error('Authentication changed; reopen this request.');
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${fresh}`);
    return fetch(url, { ...init, headers });
  }

  /** Get a fresh session token with the same bounded retry for Axios and streams. */
  private async getAuthTokenWithRetry(
    endpoint: string,
    signal?: AbortSignal,
    guard?: RequestGuard,
  ): Promise<string | null> {
    if (!this.getTokenFn) return null;
    let lastError: unknown;
    for (let attempt = 1; attempt <= AUTH_TOKEN_MAX_ATTEMPTS; attempt += 1) {
      guard?.();
      try {
        const token = await waitForTokenResult(this.getTokenFn(), signal);
        guard?.();
        if (token) return token;
        lastError = new Error('Token unavailable');
      } catch (error) {
        if (isChatAbortError(error, signal)) throw error;
        lastError = error;
      }
      guard?.();
      if (attempt < AUTH_TOKEN_MAX_ATTEMPTS) {
        console.warn(`Token fetch attempt ${attempt} failed, retrying...`);
        addBreadcrumb('auth', `Token fetch attempt ${attempt} failed, retrying`, {
          error: lastError instanceof Error ? lastError.message : 'Unknown error',
        }, 'warning');
        await waitForTokenRetry(signal);
      }
    }
    console.warn('Failed to get auth token after retries:', lastError);
    captureMessage('Token fetch failed after retries', 'error', {
      tags: { endpoint },
      extra: {
        attempts: AUTH_TOKEN_MAX_ATTEMPTS,
        lastError: lastError instanceof Error ? lastError.message : 'Unknown error',
      },
    });
    return null;
  }

  // ============================================================
  // Health
  // ============================================================

  async healthCheck(): Promise<{ status: string; database: string }> {
    const { data } = await this.client.get('/health');
    return data;
  }

  // ============================================================
  // My Recipes (user's own recipes)
  // ============================================================

  async getRecipes(limit = 20, offset = 0, sourceType?: string): Promise<PaginatedRecipes> {
    const { data } = await this.client.get('/api/recipes/', {
      params: { limit, offset, source_type: sourceType || undefined },
    });
    return data;
  }

  async getRecipe(id: string, signal?: AbortSignal, requestGuard?: RequestGuard): Promise<Recipe> {
    const revision = offlineRecipes.revision(id);
    const lease = offlineRecipes.lease(this.authScope.userId);
    const scope = recipeScope();
    try {
      const { data } = await this.client.get(`/api/recipes/${id}`, { signal, requestGuard } as GuardedRequestConfig);
      assertRecipeScope(scope);
      if (lease) void offlineRecipes.observe(lease, data, Date.now(), revision).catch(() => undefined);
      return data;
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (lease && status && [401, 403, 404, 410].includes(status)) await offlineRecipes.remove(lease, id).catch(() => undefined);
      throw error;
    }
  }

  async getRecentRecipes(limit = 10): Promise<RecipeListItem[]> {
    const { data } = await this.client.get('/api/recipes/recent', {
      params: { limit },
    });
    return data;
  }

  async searchRecipes(
    query: string = '', 
    limit = 20, 
    offset = 0,
    sourceType?: string,
    timeFilter?: string,
    tags?: string[],
    signal?: AbortSignal,
    ownership?: 'own' | 'saved' | 'all',
    mealType?: string,
  ): Promise<PaginatedRecipes> {
    const { data } = await this.client.get('/api/recipes/search', {
      signal,
      params: { 
        q: query || undefined, 
        limit,
        offset,
        source_type: sourceType || undefined,
        time_filter: timeFilter || undefined,
        tags: tags?.join(',') || undefined,
        ownership,
        meal_type: mealType || undefined,
      },
    });
    return data;
  }

  async searchByIngredients(
    ingredients: string[],
    includeSaved = true,
    includePublic = true,
    limit = 20,
  ): Promise<IngredientSearchResponse> {
    const { data } = await this.client.get('/api/recipes/search/by-ingredients', {
      params: { 
        ingredients: ingredients.join(','),
        include_saved: includeSaved,
        include_public: includePublic,
        limit,
      },
    });
    return data;
  }

  async checkDuplicate(url: string): Promise<{
    exists: boolean;
    owned_by_user?: boolean;
    is_public?: boolean;
    recipe_id?: string;
    title?: string;
  }> {
    const { data } = await this.client.get('/api/recipes/check-duplicate', {
      params: { url },
    });
    return data;
  }

  async getRecipeCount(sourceType?: string): Promise<{ count: number }> {
    const { data } = await this.client.get('/api/recipes/count', {
      params: { source_type: sourceType || undefined },
    });
    return data;
  }

  async updateRecipe(
    id: string,
    update: {
      title?: string;
      servings?: number;
      notes?: string;
      tags?: string[];
      is_public?: boolean;
    }
  ): Promise<Recipe> {
    const { data } = await this.client.put(`/api/recipes/${id}`, update);
    return data;
  }

  async deleteRecipe(id: string, requestGuard?: RequestGuard): Promise<{ message: string; id: string }> {
    const lease = offlineRecipes.lease(this.authScope.userId);
    const { data } = await this.client.delete(`/api/recipes/${id}`, { requestGuard } as GuardedRequestConfig);
    if (lease) void offlineRecipes.remove(lease, id).catch(() => undefined);
    return data;
  }

  async setRecipeSharing(id: string, isPublic: boolean): Promise<{ is_public: boolean; message: string }> {
    const { data } = await this.client.post(`/api/recipes/${id}/share`, { is_public: isPublic });
    return data;
  }

  /** Owner only: whether the recipe has an unlisted link. The link itself is never returned again. */
  async getRecipeShareLink(id: string): Promise<RecipeShareLinkStatus> {
    const { data } = await this.client.get(`/api/recipes/${id}/share-link`, { timeout: 15_000 });
    return { active: data?.active === true, created_at: typeof data?.created_at === 'string' ? data.created_at : null };
  }

  /** Owner only: creates the unlisted link, replacing (and turning off) any earlier one. */
  async createRecipeShareLink(id: string): Promise<{ url: string; created_at: string | null }> {
    const { data } = await this.client.post(`/api/recipes/${id}/share-link`, undefined, { timeout: 15_000 });
    if (typeof data?.url !== 'string' || !data.url.startsWith('https://')) throw new Error('The link wasn’t created. Please try again.');
    // created_at (#690) ties this URL to the server's current link; without it the caller won't keep the URL.
    return { url: data.url, created_at: typeof data.created_at === 'string' ? data.created_at : null };
  }


  /** Owner only: one page of recipes with an active unlisted link, newest first. */
  async listRecipeShareLinks(limit = 100, offset = 0): Promise<RecipeShareLinkSummary[]> {
    const { data } = await this.client.get('/api/recipes/share-links', { params: { limit, offset }, timeout: 15_000 });
    return Array.isArray(data) ? data : [];
  }

  async revokeRecipeShareLink(id: string): Promise<void> {
    await this.client.delete(`/api/recipes/${id}/share-link`, { timeout: 15_000 });
  }

  /**
   * Read a recipe opened from an unlisted link. Uses fetch rather than the Axios client so the
   * key never reaches the request breadcrumbs or error tags; Sentry's own breadcrumbs are redacted.
   */
  async getSharedRecipe(key: string, signal?: AbortSignal): Promise<SharedRecipe> {
    const token = await this.getAuthTokenWithRetry('/public/r/data', signal);
    const request = timeoutSignal(LINK_REQUEST_TIMEOUT_MS, signal, (this as any).ownerSignal);
    try {
      const response = await this.fetchWithAuthRetry(`${API_BASE_URL}/public/r/${encodeURIComponent(key)}/data`, {
        signal: request.signal,
        headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      if (!response.ok) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        throw Object.assign(new Error('This recipe isn’t available.'), {
          status: response.status, ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
        });
      }
      return await response.json();
    } finally {
      request.done();
    }
  }

  /**
   * Save a recipe opened from a Håfa link as a private copy in this account's library. Idempotent:
   * saving again returns the same copy. Uses fetch for the same reason as getSharedRecipe.
   */
  async saveSharedRecipe(key: string, requestGuard?: RequestGuard): Promise<{ recipe_id: string }> {
    const token = await this.getAuthTokenWithRetry('/public/r/save', (this as any).ownerSignal, requestGuard);
    if (!token) throw Object.assign(new Error('Sign in to save this recipe.'), { status: 401 });
    requestGuard?.();
    const request = timeoutSignal(LINK_REQUEST_TIMEOUT_MS, (this as any).ownerSignal);
    let response: Response;
    let body: any;
    try {
      response = await this.fetchWithAuthRetry(`${API_BASE_URL}/public/r/${encodeURIComponent(key)}/save`, {
        method: 'POST',
        signal: request.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      }, requestGuard);
      body = await response.json().catch(() => null);
    } finally {
      request.done();
    }
    requestGuard?.();
    if (!response.ok || typeof body?.recipe_id !== 'string') {
      const retryAfter = Number(response.headers.get('Retry-After'));
      throw Object.assign(new Error('The recipe wasn’t saved.'), {
        status: response.ok ? 500 : response.status,
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
      });
    }
    return { recipe_id: body.recipe_id };
  }

  async getPublishingDisclosure(): Promise<PublishingDisclosureStatus> {
    const { data } = await this.client.get('/api/users/me/publishing-disclosure', { timeout: 10_000 });
    return data;
  }

  async getRecipeDefaults(): Promise<RecipeDefaults> {
    const { data } = await this.client.get('/api/users/me/recipe-defaults', { timeout: 10_000 });
    return data;
  }

  /** `onlyIfUnset` moves this phone's old choice without overwriting one made elsewhere. */
  async updateRecipeDefaults(visibility: DefaultVisibility, options?: { onlyIfUnset?: boolean }): Promise<RecipeDefaults> {
    const { data } = await this.client.put(
      '/api/users/me/recipe-defaults',
      { default_visibility: visibility, only_if_unset: options?.onlyIfUnset ?? false },
      { timeout: 10_000 },
    );
    return data;
  }

  async acceptPublishingDisclosure(version: number): Promise<PublishingDisclosureStatus> {
    const { data } = await this.client.post(
      '/api/users/me/publishing-disclosure',
      { version },
      { timeout: 10_000 },
    );
    return data;
  }

  async reExtractRecipe(id: string, location: string = "Guam"): Promise<Recipe> {
    const { data } = await this.client.post(`/api/recipes/${id}/re-extract`, { location });
    return data;
  }

  async startReExtraction(recipeId: string, location: string = "Guam", idempotencyKey?: string, requestGuard?: RequestGuard): Promise<{
    job_id: string | null;
    status: string;
    message: string;
    recipe_id: string;
    is_existing?: boolean;
  }> {
    const { data } = await this.client.post(
      `/api/re-extract/${recipeId}/async`,
      { location },
      { requestGuard, ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}) } as GuardedRequestConfig,
    );
    return data;
  }

  async createManualRecipe(
    recipeData: {
      title: string;
      servings?: number | null;
      prep_time?: string | null;
      cook_time?: string | null;
      total_time?: string | null;
      ingredients: Array<{
        name: string;
        quantity?: string | null;
        unit?: string | null;
        notes?: string | null;
        quantityEstimate?: QuantityEstimate | null;
      }>;
      steps: string[];
      /** The same, kept in the recipe's parts. */
      components?: ReturnType<typeof import('./recipeEditor').componentsToSave>;
      equipment?: string[];
      notes?: string | null;
      tags?: string[] | null;
      is_public?: boolean;
      nutrition?: NutritionEstimateValues | null;
      nutrition_total?: NutritionEstimateValues | null;
      nutrition_serving_basis?: 'source' | 'recipe_servings' | 'whole_recipe';
      nutrition_assumptions?: string[];
      nutrition_source_serving_size?: string | null;
      nutrition_source_per_serving?: NutritionEstimateValues | null;
      source_type?: 'manual' | CaptureSourceType;
    },
    imageUri?: string | null,
    requestGuard?: RequestGuard
  ): Promise<Recipe> {
    // Create form data for multipart upload
    const formData = new FormData();
    formData.append('recipe_data', JSON.stringify(recipeData));
    
    if (imageUri) await appendRecipeImage(formData, 'image', imageUri);

    // Use fetch for multipart form data (axios has issues with FormData in React Native)
    const token = await this.getAuthTokenWithRetry('/api/recipes/manual');
    requestGuard?.();
    
    const response = await this.fetchWithAuthRetry(`${API_BASE_URL}/api/recipes/manual`, {
      signal: (this as any).ownerSignal,
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    }, requestGuard);
    
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || 'Failed to create recipe');
    }
    
    return response.json();
  }

  // ============================================================
  // Discover (public recipes)
  // ============================================================

  async getPublicRecipes(
    limit = 20, 
    offset = 0, 
    sourceType?: string,
    sort: 'recent' | 'random' | 'popular' = 'recent',
    extractorId?: string,
    mealType?: string,
  ): Promise<PaginatedRecipes> {
    const { data } = await this.client.get('/api/recipes/discover', {
      params: { 
        limit, 
        offset, 
        source_type: sourceType || undefined, 
        sort,
        extractor_id: extractorId || undefined,
        meal_type: mealType || undefined,
      },
    });
    return data;
  }

  async getRandomRecipe(mealType?: string, sourceType?: string, scope?: 'library'): Promise<RecipeListItem> {
    const { data } = await this.client.get('/api/recipes/discover/random', {
      params: { 
        meal_type: mealType || undefined,
        source_type: sourceType || undefined,
        ...(scope && { scope }),
      },
    });
    return data;
  }

  async searchPublicRecipes(
    query: string = '', 
    limit = 20, 
    offset = 0,
    sourceType?: string,
    timeFilter?: string,
    tags?: string[],
    extractorId?: string,
    mealType?: string,
    signal?: AbortSignal,
  ): Promise<PaginatedRecipes> {
    const { data } = await this.client.get('/api/recipes/discover/search', {
      signal,
      params: { 
        q: query || undefined, 
        limit,
        offset,
        source_type: sourceType || undefined,
        time_filter: timeFilter || undefined,
        tags: tags?.join(',') || undefined,
        extractor_id: extractorId || undefined,
        meal_type: mealType || undefined,
      },
    });
    return data;
  }

  async getPublicRecipeCount(sourceType?: string): Promise<{ count: number }> {
    const { data } = await this.client.get('/api/recipes/discover/count', {
      params: { source_type: sourceType || undefined },
    });
    return data;
  }

  async getPopularTags(scope: 'user' | 'public' = 'user', limit = 20): Promise<{ tag: string; count: number }[]> {
    const { data } = await this.client.get('/api/recipes/tags/popular', {
      params: { scope, limit },
    });
    return data;
  }

  async getTopContributors(limit = 8): Promise<{ user_id: string; contributor_id?: string; display_name: string; recipe_count: number }[]> {
    const { data } = await this.client.get('/api/recipes/discover/contributors', {
      params: { limit },
    });
    return data;
  }

  async getAllContributors(): Promise<{ user_id: string; contributor_id?: string; display_name: string; recipe_count: number }[]> {
    const { data } = await this.client.get('/api/recipes/discover/contributors', {
      params: { limit: 100 },
    });
    return data;
  }

  // ============================================================
  // Community safety
  // ============================================================

  async createReport(payload: ReportCreatePayload): Promise<SafetyReport> {
    const { data } = await this.client.post('/api/reports', payload);
    return data;
  }

  async getMyReports(): Promise<SafetyReport[]> {
    const { data } = await this.client.get('/api/reports/mine');
    return data;
  }

  async createAppeal(payload: AppealCreatePayload): Promise<SafetyReport> {
    const { data } = await this.client.post('/api/appeals', payload);
    return data;
  }

  async getSafetyStatus(): Promise<SafetyStatus> {
    const { data } = await this.client.get('/api/safety/status');
    return data;
  }

  async getBlockedContributors(): Promise<BlockedContributor[]> {
    const { data } = await this.client.get('/api/blocks');
    return data;
  }

  async blockContributor(contributorId: string): Promise<BlockedContributor> {
    const { data } = await this.client.post(`/api/blocks/${encodeURIComponent(contributorId)}`);
    return data;
  }

  async unblockContributor(contributorId: string): Promise<void> {
    await this.client.delete(`/api/blocks/${encodeURIComponent(contributorId)}`);
  }

  async getSimilarRecipes(recipeId: string, limit = 6): Promise<RecipeListItem[]> {
    const { data } = await this.client.get(`/api/recipes/similar/${recipeId}`, {
      params: { limit },
    });
    return data;
  }

  // ============================================================
  // Extraction
  // ============================================================

  async extractRecipe(request: ExtractRequest): Promise<ExtractResponse> {
    const { data } = await this.client.post('/api/extract', {
      url: request.url,
      location: request.location || 'Guam',
      notes: request.notes || '',
      is_public: request.is_public ?? false,
    });
    return data;
  }

  async startAsyncExtraction(
    request: ExtractRequest,
    idempotencyKey?: string,
    requestGuard?: RequestGuard,
  ): Promise<{
    job_id: string | null;
    status: string;
    message?: string;
    recipe_id?: string;
    is_existing?: boolean;
  }> {
    const { data } = await this.client.post(
      '/api/extract/async',
      {
        url: request.url,
        location: request.location || 'Guam',
        notes: request.notes || '',
        is_public: request.is_public ?? false,
      },
      { requestGuard, ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}) } as GuardedRequestConfig,
    );
    return data;
  }

  /**
   * Extract recipe from an image using OCR (Vision AI).
   * Supports handwritten and printed recipes.
   */
  async extractRecipeFromImage(
    image: string | RecipeImageUpload,
    location: string = 'Guam'
  ): Promise<OCRExtractionResult> {
    // Create form data with the image
    const formData = new FormData();
    
    await appendRecipeImage(formData, 'image', image);

    formData.append('location', location);
    
    const { data } = await this.client.post('/api/extract/ocr', formData, {
      headers: {
        // Disable the client's JSON default; the transport supplies the multipart boundary.
        'Content-Type': false,
      },
      timeout: 90000, // 90 seconds for OCR
    });
    
    return data;
  }

  /**
   * Extract recipe from multiple images using OCR (Vision AI).
   * Use for multi-page recipes, front/back recipe cards, etc.
   */
  async extractRecipeFromMultipleImages(
    images: Array<string | RecipeImageUpload>,
    location: string = 'Guam'
  ): Promise<OCRExtractionResult> {
    // Create form data with all images
    const formData = new FormData();
    
    for (const [index, image] of images.entries()) {
      await appendRecipeImage(formData, 'images', image, `photo_${index}.jpg`);
    }

    formData.append('location', location);
    
    // Increase timeout for multiple images (90s base + 30s per additional image)
    const timeout = 90000 + (images.length - 1) * 30000;
    
    const { data } = await this.client.post('/api/extract/ocr/multi', formData, {
      headers: {
        // Disable the client's JSON default; the transport supplies the multipart boundary.
        'Content-Type': false,
      },
      timeout,
    });
    
    return data;
  }

  /** Extract a reviewable recipe draft from user-pasted text. */
  async extractRecipeFromText(
    text: string,
    location: string = 'Guam'
  ): Promise<{
    success: boolean;
    recipe?: any;
    error?: string;
    model_used?: string;
    latency_seconds?: number;
  }> {
    const { data } = await this.client.post(
      '/api/extract/text',
      { text, location },
      { timeout: 90000 },
    );
    return data;
  }

  async getJobStatus(jobId: string): Promise<JobStatus> {
    const { data } = await this.client.get(`/api/jobs/${jobId}`);
    return data;
  }

  async getExtractionJobs(options: {
    limit?: number;
    activeOnly?: boolean;
    includeCancelled?: boolean;
    jobKind?: 'extract' | 'reextract';
    idempotencyKey?: string;
  } = {}): Promise<JobStatus[]> {
    const { data } = await this.client.get('/api/jobs', {
      params: {
        limit: options.limit ?? 8,
        active_only: options.activeOnly || undefined,
        include_cancelled: options.includeCancelled,
        job_kind: options.jobKind,
        idempotency_key: options.idempotencyKey,
      },
    });
    return data;
  }

  async saveFailedExtractionDraft(jobId: string): Promise<{ recipe_id: string; is_existing: boolean }> {
    const { data } = await this.client.post(`/api/jobs/${jobId}/save-draft`);
    return data;
  }

  /**
   * Cancel an extraction job.
   */
  async cancelJob(jobId: string): Promise<{ message: string; job_id: string }> {
    const { data } = await this.client.delete(`/api/jobs/${jobId}`);
    return data;
  }

  /**
   * Save a recipe extracted via OCR (photo scanning).
   */
  async saveOcrRecipe(params: {
    extracted: any;
    is_public?: boolean;
  }): Promise<Recipe> {
    const { data } = await this.client.post('/api/recipes/from-ocr', {
      extracted: params.extracted,
      is_public: params.is_public ?? false,
    });
    return data;
  }

  /** Save a source-aware recipe created by a photo or pasted-text capture. */
  async saveCapturedRecipe(params: {
    extracted: any;
    source_type: CaptureSourceType;
    is_public?: boolean;
    capture_id?: string;
    original_pages?: RecipeImageUpload[];
    requestGuard?: RequestGuard;
  }): Promise<Recipe> {
    const { data } = await this.client.post('/api/recipes/from-capture', {
      extracted: params.extracted,
      source_type: params.source_type,
      is_public: params.is_public ?? false,
      ...(params.capture_id ? { capture_id: params.capture_id } : {}),
    }, { requestGuard: params.requestGuard } as GuardedRequestConfig);
    if (params.original_pages?.length) {
      params.requestGuard?.();
      const rejected = () => new OriginalPagesRejectedError('Your recipe is saved, but these original pages could not be kept. Keep them here or continue without the pages.', data.id);
      const { File } = await import('expo-file-system');
      const sizes = Platform.OS === 'web' ? [] : params.original_pages.map(image => new File(image.uri).size || 0);
      if (sizes.some(size => size > 10 * 1024 * 1024) || sizes.reduce((total, size) => total + size, 0) > 30 * 1024 * 1024) throw rejected();
      const form = new FormData();
      for (const [index, image] of params.original_pages.entries()) {
        await appendRecipeImage(form, 'files', image, `page_${index + 1}.jpg`);
        params.requestGuard?.();
      }
      try {
        await this.client.post(`/api/recipes/${data.id}/source-pages`, form, {
          headers: { 'Content-Type': false }, requestGuard: params.requestGuard,
        } as GuardedRequestConfig);
      } catch (error) {
        // The recipe/capture ID already reconciled: a previous page upload can
        // have committed before its response was lost. Never replace originals.
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status === 413 || status === 422) throw rejected();
        if (status !== 409) throw error;
      }
      params.requestGuard?.();
    }
    return data;
  }

  async getRecipeSourcePages(id: string): Promise<{ pages: { page: number; url: string }[] }> {
    const { data } = await this.client.get(`/api/recipes/${id}/source-pages`);
    return data;
  }

  async removeRecipeSourcePages(id: string) {
    await this.client.delete(`/api/recipes/${id}/source-pages`);
  }

  async getLocations(): Promise<{ locations: Location[]; default: string }> {
    const { data } = await this.client.get('/api/locations');
    return data;
  }

  // ============================================================
  // Grocery List
  // ============================================================

  async getPantrySnapshot(scope: 'active' | 'personal' = 'active', requestGuard?: RequestGuard): Promise<PantrySnapshot> {
    const { data } = await this.client.get('/api/pantry/snapshot', { params: { scope }, requestGuard } as GuardedRequestConfig);
    return data;
  }

  async syncPantryMutation(mutation: PantryMutationRequest, requestGuard?: RequestGuard): Promise<PantrySnapshot> {
    const { data } = await this.client.post('/api/pantry/sync', mutation, { requestGuard } as GuardedRequestConfig);
    return data.snapshot;
  }

  async transferGroceriesToPantry(input: {
    mutation_id: string;
    space_id: string;
    list_id: string;
    items: PantryTransferLine[];
  }, requestGuard?: RequestGuard): Promise<PantrySnapshot> {
    const { data } = await this.client.post('/api/pantry/from-groceries', input, { requestGuard } as GuardedRequestConfig);
    return data.snapshot;
  }

  async copyPersonalPantryToHousehold(input: {
    mutation_id: string;
    space_id: string;
  }, requestGuard?: RequestGuard): Promise<PantrySnapshot> {
    const { data } = await this.client.post('/api/pantry/copy-personal', input, { requestGuard } as GuardedRequestConfig);
    return data.snapshot;
  }

  async getGroceryList(includeChecked = true): Promise<GroceryItem[]> {
    const { data } = await this.client.get('/api/grocery/', {
      params: { include_checked: includeChecked },
    });
    return data;
  }

  async getGroceryCount(): Promise<GroceryCount> {
    const { data } = await this.client.get('/api/grocery/count');
    return data;
  }

  async getGrocerySnapshot(): Promise<GrocerySnapshot> {
    const { data } = await this.client.get('/api/grocery/snapshot');
    return data;
  }

  async syncGroceryMutation(
    mutation: GroceryMutationRequest,
    requestGuard?: RequestGuard,
  ): Promise<GroceryMutationResponse> {
    const { data } = await this.client.post('/api/grocery/sync', mutation, {
      requestGuard,
    } as GuardedRequestConfig);
    return data;
  }

  async issueGroceryWidgetCredential(
    installationId: string,
    requestGuard?: RequestGuard,
  ): Promise<GroceryWidgetCredential> {
    const { data } = await this.client.post(
      '/api/grocery/widget/credentials',
      { installation_id: installationId },
      { requestGuard } as GuardedRequestConfig,
    );
    return data;
  }

  async revokeGroceryWidgetCredential(
    credentialId: string,
    requestGuard?: RequestGuard,
  ): Promise<void> {
    await this.client.delete(`/api/grocery/widget/credentials/${credentialId}`, {
      requestGuard,
    } as GuardedRequestConfig);
  }

  async addGroceryItem(item: GroceryItemCreate): Promise<GroceryItem> {
    const { data } = await this.client.post('/api/grocery/', item);
    return data;
  }

  async addGroceryItemsFromRecipe(
    recipeId: string,
    recipeTitle: string,
    ingredients: GroceryItemCreate[]
  ): Promise<GroceryItem[]> {
    const { data } = await this.client.post('/api/grocery/from-recipe', {
      recipe_id: recipeId,
      recipe_title: recipeTitle,
      ingredients,
    });
    return data;
  }

  async toggleGroceryItem(id: string): Promise<GroceryItem> {
    const { data } = await this.client.put(`/api/grocery/${id}/toggle`);
    return data;
  }

  async updateGroceryItem(
    id: string,
    update: Partial<GroceryItemCreate> & { checked?: boolean }
  ): Promise<GroceryItem> {
    const { data } = await this.client.put(`/api/grocery/${id}`, update);
    return data;
  }

  async deleteGroceryItem(id: string): Promise<{ message: string; id: string }> {
    const { data } = await this.client.delete(`/api/grocery/${id}`);
    return data;
  }

  async clearCheckedGroceryItems(): Promise<{ message: string; count: number }> {
    const { data } = await this.client.delete('/api/grocery/clear/checked');
    return data;
  }

  async clearAllGroceryItems(): Promise<{ message: string; count: number }> {
    const { data } = await this.client.delete('/api/grocery/clear/all');
    return data;
  }

  async clearRecipeGroceryItems(recipeId: string): Promise<{ message: string; count: number; recipe_id: string }> {
    const { data } = await this.client.delete(`/api/grocery/clear/recipe/${recipeId}`);
    return data;
  }

  // ============================================================
  // Shared Grocery List
  // ============================================================

  async getGroceryListInfo(): Promise<GroceryListInfo> {
    const { data } = await this.client.get('/api/grocery/list');
    return data;
  }

  async createGroceryInvite(requestGuard?: RequestGuard): Promise<GroceryInvite> {
    const { data } = await this.client.post(
      '/api/grocery/list/invite',
      undefined,
      { requestGuard } as GuardedRequestConfig,
    );
    return data;
  }

  async getInvitePreview(code: string): Promise<InvitePreview> {
    const { data } = await this.client.get(`/api/grocery/list/invite/${code}`);
    return data;
  }

  async joinGroceryList(code: string, requestGuard?: RequestGuard): Promise<{ message: string }> {
    const { data } = await this.client.post(
      `/api/grocery/list/join/${code}`,
      undefined,
      { requestGuard } as GuardedRequestConfig,
    );
    return data;
  }

  async leaveGroceryList(requestGuard?: RequestGuard): Promise<{ message: string }> {
    const { data } = await this.client.delete('/api/grocery/list/leave', {
      requestGuard,
    } as GuardedRequestConfig);
    return data;
  }

  async removeGroceryListMember(
    userId: string,
    requestGuard?: RequestGuard,
  ): Promise<{ message: string }> {
    const { data } = await this.client.delete(`/api/grocery/list/members/${userId}`, {
      requestGuard,
    } as GuardedRequestConfig);
    return data;
  }

  // ============================================================
  // Recipe Chat
  // ============================================================

  /** Prefer progressive NDJSON, falling back only when an older API lacks the route. */
  private async streamChatWithFallback(
    streamPath: string,
    fallbackPath: string,
    payload: ChatRequest,
    onDelta?: ChatDeltaHandler,
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    const guard = this.recipeWriteGuard();
    const token = await this.getAuthTokenWithRetry(streamPath, signal, guard);
    guard();
    try {
      const result = await streamChatRequest({
        url: `${API_BASE_URL}${streamPath}`,
        token,
        payload,
        onDelta,
        refreshToken: () => this.refreshRejectedToken((this as any).ownerSignal ?? signal, guard),
        signal: (this as any).ownerSignal ?? signal,
      });
      guard();
      addBreadcrumb('api', `POST ${streamPath}`, { status: 200, streamed: true }, 'info');
      return result;
    } catch (error) {
      if (error instanceof ChatStreamUnavailableError && !signal?.aborted) {
        const { data } = await this.client.post<ChatResponse>(fallbackPath, payload, { signal });
        onDelta?.(data.response, data.response);
        return { ...data, recipe_refs: parseRecipeRefs(data.recipe_refs) };
      }
      if (!isChatAbortError(error, signal)) {
        const streamError = error as {
          code?: string;
          message?: string;
          response?: { status?: number; data?: unknown };
        };
        const status = streamError.response?.status;
        addBreadcrumb('api', `POST ${streamPath} failed`, {
          status,
          error: streamError.message || 'Unknown error',
          streamed: true,
        }, 'error');
        if (streamError.code === 'ERR_NETWORK') {
          captureMessage('API network error', 'warning', {
            tags: { endpoint: streamPath, method: 'POST' },
          });
        } else if (status === 401) {
          captureMessage('Auth token rejected by server', 'warning', {
            tags: { endpoint: streamPath, method: 'POST' },
          });
        } else if (status && status >= 500 && error instanceof Error) {
          captureError(error, {
            tags: { endpoint: streamPath, method: 'POST', status: String(status) },
            extra: { responseData: streamError.response?.data },
          });
        }
      }
      throw error;
    }
  }

  async chatAboutRecipe(
    recipeId: string,
    message: string,
    history: ChatMessage[] = [],
    imageBase64?: string
  ): Promise<ChatResponse> {
    const { data } = await this.client.post(`/api/recipes/${recipeId}/chat`, {
      message,
      history,
      image_base64: imageBase64,
    });
    return data;
  }

  async streamChatAboutRecipe(
    recipeId: string,
    message: string,
    history: ChatMessage[] = [],
    imageBase64?: string,
    onDelta?: ChatDeltaHandler,
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    const path = `/api/recipes/${encodeURIComponent(recipeId)}/chat`;
    return this.streamChatWithFallback(
      `${path}/stream`,
      path,
      { message, history, image_base64: imageBase64 },
      onDelta,
      signal,
    );
  }

  /**
   * General cooking chat assistant (not recipe-specific).
   */
  async chatCookingAssistant(
    message: string,
    history: ChatMessage[] = [],
    imageBase64?: string
  ): Promise<ChatResponse> {
    const { data } = await this.client.post('/api/chat/cooking', {
      message,
      history,
      image_base64: imageBase64,
    });
    return data;
  }

  async streamChatCookingAssistant(
    message: string,
    history: ChatMessage[] = [],
    imageBase64?: string,
    onDelta?: ChatDeltaHandler,
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    return this.streamChatWithFallback(
      '/api/chat/cooking/stream',
      '/api/chat/cooking',
      { message, history, image_base64: imageBase64 },
      onDelta,
      signal,
    );
  }

  /**
   * Upload a chat image to S3 for persistent storage.
   * Returns the S3 URL that can be used in chat history.
   */
  async uploadChatImage(
    imageBase64: string,
    signal?: AbortSignal,
  ): Promise<{ image_url: string }> {
    const { data } = await this.client.post('/api/recipes/ai/upload-chat-image', {
      image_base64: imageBase64,
    }, { signal });
    return data;
  }

  /** Resolve the auth session to the backend's durable application owner. */
  async getCurrentUserIdentity(): Promise<{ id: string }> {
    const scope = this.authScope;
    const authority = recipeScope();
    try {
      const { data } = await this.client.get('/api/users/me/identity', { timeout: 10_000 });
      assertRecipeScope(authority);
      if (scope === this.authScope && scope.userId) await offlineRecipes.verify(scope.userId, data.id);
      return data;
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (scope === this.authScope && scope.userId && status && [401, 403, 409, 410].includes(status)) {
        // Offline access ends before the recipe clear makes the gate check this account again.
        const { clearVerifiedAccountOwner } = await import('./accountOnboarding');
        // The import yields, so an account switch in between leaves the new account's access alone.
        if (scope !== this.authScope) throw error;
        const revoked = clearVerifiedAccountOwner().catch(() => undefined);
        await offlineRecipes.clear().catch(() => undefined);
        await revoked;
      }
      throw error;
    }
  }

  async createShareCredential(input: { installation_id: string; location?: string; is_public?: boolean }, requestGuard?: RequestGuard): Promise<{
    credential_id: string; token: string; account_scope_id: string;
    expires_at: string; location: string; is_public: boolean;
  }> {
    const { data } = await this.client.post('/api/share/credentials', input, { requestGuard } as GuardedRequestConfig);
    return data;
  }

  async refreshRecipeNutrition(recipeId: string, expectedContentRevision?: number): Promise<Recipe> {
    const { data } = await this.client.post(`/api/recipes/${recipeId}/nutrition`, {
      ...(expectedContentRevision !== undefined ? { expected_content_revision: expectedContentRevision } : {}),
    });
    return data;
  }

  /** Delete exact app-owned image objects when their local conversation is cleared. */
  async deleteChatImages(imageUrls: string[]): Promise<{ deleted: number }> {
    let deleted = 0;
    for (let start = 0; start < imageUrls.length; start += 50) {
      const { data } = await this.client.post('/api/recipes/ai/delete-chat-images', {
        image_urls: imageUrls.slice(start, start + 50),
      });
      deleted += data.deleted;
    }
    return { deleted };
  }

  async suggestTags(title: string, ingredients: string[]): Promise<{ tags: string[] }> {
    const { data } = await this.client.post('/api/recipes/ai/suggest-tags', {
      title,
      ingredients,
    });
    return data;
  }

  async estimateNutrition(
    ingredients: string[],
    servings: number | null = null,
  ): Promise<NutritionEstimateResponse> {
    const { data } = await this.client.post('/api/recipes/ai/estimate-nutrition', {
      ingredients,
      servings,
    });
    return data;
  }

  // ============================================================
  // Recipe Editing
  // ============================================================

  async editRecipe(
    recipeId: string,
    editData: {
      title: string;
      servings?: number | null;
      prep_time?: string | null;
      cook_time?: string | null;
      total_time?: string | null;
      components?: Array<{
        name: string;
        ingredients: Array<{
          name: string;
          quantity?: string | null;
          unit?: string | null;
          notes?: string | null;
          estimatedCost?: number | null;
          quantityEstimate?: QuantityEstimate | null;
          siteSuggestion?: SiteSuggestion | null;
        }>;
        steps: string[];
        notes?: string | null;
      }>;
      ingredients: Array<{
        name: string;
        quantity?: string | null;
        unit?: string | null;
        notes?: string | null;
        estimatedCost?: number | null;
        quantityEstimate?: QuantityEstimate | null;
        siteSuggestion?: SiteSuggestion | null;
      }>;
      steps: string[];
      equipment?: string[];
      notes?: string | null;
      tags?: string[] | null;
      is_public?: boolean;
      /** Takes the saved photo away. A new photo is sent instead of this. */
      remove_photo?: boolean;
      nutrition?: NutritionEstimateValues | null;
      nutrition_total?: NutritionEstimateValues | null;
      nutrition_serving_basis?: 'source' | 'recipe_servings' | 'whole_recipe';
      nutrition_assumptions?: string[];
      nutrition_recalculated?: boolean;
      nutrition_model?: string | null;
      review_content_revision?: number;
      verified_paths?: string[];
      resolved_issue_ids?: string[];
    },
    imageUri?: string | null,
    requestGuard?: RequestGuard,
  ): Promise<Recipe> {
    requestGuard = this.recipeWriteGuard(requestGuard);
    // If no image, use simple PATCH
    if (!imageUri) {
      const { data } = await this.client.patch(`/api/recipes/${recipeId}`, editData, { requestGuard } as GuardedRequestConfig);
      return data;
    }

    // With image, use FormData
    const formData = new FormData();
    formData.append('recipe_data', JSON.stringify(editData));
    
    await appendRecipeImage(formData, 'image', imageUri);
    requestGuard();

    const token = await this.getAuthTokenWithRetry(`/api/recipes/${recipeId}/edit`);
    requestGuard();
    if (!token) throw new Error('Sign in again before saving this recipe.');
    
    const response = await this.fetchWithAuthRetry(`${API_BASE_URL}/api/recipes/${recipeId}/edit`, {
      signal: (this as any).ownerSignal,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    }, requestGuard);
    
    if (!response.ok) {
      const error = await response.json().catch(() => ({ detail: 'Failed to update recipe' }));
      const detail = error?.detail;
      throw new Error(
        typeof detail === 'string'
          ? detail
          : detail?.message || 'Failed to update recipe',
      );
    }
    
    return response.json();
  }

  async restoreOriginalRecipe(recipeId: string, requestGuard?: RequestGuard): Promise<Recipe> {
    requestGuard = this.recipeWriteGuard(requestGuard);
    const { data } = await this.client.post(`/api/recipes/${recipeId}/restore`, null, { requestGuard } as GuardedRequestConfig);
    return data;
  }

  async checkHasOriginal(recipeId: string, signal?: AbortSignal, requestGuard?: RequestGuard): Promise<{ has_original: boolean; source_type: string }> {
    const { data } = await this.client.get(`/api/recipes/${recipeId}/has-original`, { signal, requestGuard } as GuardedRequestConfig);
    return data;
  }

  // ============================================================
  // Saved/Bookmarked Recipes
  // ============================================================

  async saveRecipe(recipeId: string, requestGuard?: RequestGuard): Promise<{ saved: boolean; message: string }> {
    const guard = this.recipeWriteGuard(requestGuard);
    const revision = offlineRecipes.revision(recipeId);
    const lease = offlineRecipes.lease(this.authScope.userId);
    const { data } = await this.client.post(`/api/recipes/${recipeId}/save`, undefined, { requestGuard: guard } as GuardedRequestConfig);
    guard();
    if (lease) void offlineRecipes.markSaved(lease, recipeId, data.saved, revision).catch(() => undefined);
    return data;
  }

  async unsaveRecipe(recipeId: string, requestGuard?: RequestGuard): Promise<{ saved: boolean; message: string }> {
    const guard = this.recipeWriteGuard(requestGuard);
    const lease = offlineRecipes.lease(this.authScope.userId);
    const { data } = await this.client.delete(`/api/recipes/${recipeId}/save`, { requestGuard: guard } as GuardedRequestConfig);
    guard();
    if (lease) void offlineRecipes.markSaved(lease, recipeId, data.saved).catch(() => undefined);
    return data;
  }

  async checkRecipeSaved(recipeId: string, requestGuard?: RequestGuard): Promise<{ is_saved: boolean }> {
    const guard = this.recipeWriteGuard(requestGuard);
    const revision = offlineRecipes.revision(recipeId);
    const lease = offlineRecipes.lease(this.authScope.userId);
    const { data } = await this.client.get(`/api/recipes/${recipeId}/saved`, { requestGuard: guard } as GuardedRequestConfig);
    guard();
    if (lease) void offlineRecipes.markSaved(lease, recipeId, data.is_saved, revision).catch(() => undefined);
    return data;
  }

  async getSavedRecipes(limit = 20, offset = 0): Promise<PaginatedRecipes> {
    const { data } = await this.client.get('/api/recipes/saved/list', {
      params: { limit, offset },
    });
    return data;
  }

  async getSavedRecipesCount(): Promise<{ count: number }> {
    const { data } = await this.client.get('/api/recipes/saved/count');
    return data;
  }

  // ============================================================
  // Personal Recipe Notes
  // ============================================================

  async getRecipeNote(recipeId: string): Promise<{
    id: string;
    recipe_id: string;
    note_text: string;
    created_at: string | null;
    updated_at: string | null;
  } | null> {
    const { data } = await this.client.get(`/api/recipes/${recipeId}/notes`);
    return data;
  }

  async updateRecipeNote(recipeId: string, noteText: string): Promise<{
    id: string;
    recipe_id: string;
    note_text: string;
    created_at: string | null;
    updated_at: string | null;
  }> {
    const { data } = await this.client.put(`/api/recipes/${recipeId}/notes`, {
      note_text: noteText,
    });
    return data;
  }

  async deleteRecipeNote(recipeId: string): Promise<{ deleted: boolean; message: string }> {
    const { data } = await this.client.delete(`/api/recipes/${recipeId}/notes`);
    return data;
  }

  // ============================================================
  // Recipe Version History
  // ============================================================

  async getRecipeVersions(recipeId: string): Promise<{
    id: string;
    recipe_id: string;
    version_number: number;
    change_type: string;
    change_summary: string | null;
    created_by: string | null;
    created_at: string | null;
    title: string | null;
  }[]> {
    const { data } = await this.client.get(`/api/recipes/${recipeId}/versions`);
    return data;
  }

  async getRecipeVersionDetail(recipeId: string, versionId: string): Promise<{
    id: string;
    recipe_id: string;
    version_number: number;
    extracted: any;
    thumbnail_url: string | null;
    change_type: string;
    change_summary: string | null;
    created_by: string | null;
    created_at: string | null;
  }> {
    const { data } = await this.client.get(`/api/recipes/${recipeId}/versions/${versionId}`);
    return data;
  }

  async restoreRecipeVersion(recipeId: string, versionId: string): Promise<any> {
    const requestGuard = this.recipeWriteGuard();
    const { data } = await this.client.post(`/api/recipes/${recipeId}/versions/${versionId}/restore`, undefined, { requestGuard } as GuardedRequestConfig);
    return data;
  }

  async getRecipeVersionCount(recipeId: string): Promise<{ count: number }> {
    const { data } = await this.client.get(`/api/recipes/${recipeId}/versions/count`);
    return data;
  }

  // ============================================================
  // Collections
  // ============================================================

  async getCollections(signal?: AbortSignal, requestGuard?: RequestGuard): Promise<Collection[]> {
    const { data } = await this.client.get('/api/collections', { signal, requestGuard } as GuardedRequestConfig);
    return data;
  }

  async createCollection(name: string, emoji?: string, requestGuard?: RequestGuard): Promise<Collection> {
    const { data } = await this.client.post('/api/collections', { name, emoji }, { requestGuard } as GuardedRequestConfig);
    return data;
  }

  async updateCollection(collectionId: string, updates: { name?: string; emoji?: string }, requestGuard?: RequestGuard): Promise<Collection> {
    const { data } = await this.client.put(`/api/collections/${collectionId}`, updates, { requestGuard } as GuardedRequestConfig);
    return data;
  }

  async deleteCollection(collectionId: string, requestGuard?: RequestGuard): Promise<void> {
    await this.client.delete(`/api/collections/${collectionId}`, { requestGuard } as GuardedRequestConfig);
  }

  async getCollectionRecipes(collectionId: string, signal?: AbortSignal, requestGuard?: RequestGuard): Promise<CollectionRecipe[]> {
    const { data } = await this.client.get(`/api/collections/${collectionId}/recipes`, { signal, requestGuard } as GuardedRequestConfig);
    return data;
  }

  async addRecipeToCollection(collectionId: string, recipeId: string, requestGuard?: RequestGuard): Promise<void> {
    await this.client.post(`/api/collections/${collectionId}/recipes`, { recipe_id: recipeId }, { requestGuard } as GuardedRequestConfig);
  }

  async removeRecipeFromCollection(collectionId: string, recipeId: string, requestGuard?: RequestGuard): Promise<void> {
    await this.client.delete(`/api/collections/${collectionId}/recipes/${recipeId}`, { requestGuard } as GuardedRequestConfig);
  }

  async getRecipeCollections(recipeId: string, signal?: AbortSignal, requestGuard?: RequestGuard): Promise<string[]> {
    const { data } = await this.client.get(`/api/collections/recipe/${recipeId}/collections`, { signal, requestGuard } as GuardedRequestConfig);
    return data;
  }

  // ============================================================
  // Meal Planning
  // ============================================================

  async getMealPlanWeek(weekOf?: string): Promise<WeekPlan> {
    const { data } = await this.client.get('/api/meal-plans/week', {
      params: weekOf ? { week_of: weekOf } : undefined,
    });
    return data;
  }

  async getMealPlanDay(targetDate?: string): Promise<DayMeals> {
    const { data } = await this.client.get('/api/meal-plans/day', {
      params: targetDate ? { target_date: targetDate } : undefined,
    });
    return data;
  }

  async getRecipeMealPlanEntries(
    recipeId: string,
    startDate?: string,
  ): Promise<MealPlanEntry[]> {
    const { data } = await this.client.get(`/api/meal-plans/recipe/${recipeId}`, {
      params: startDate ? { start_date: startDate } : undefined,
    });
    return data;
  }

  async addMealPlanEntry(entry: MealPlanEntryCreate): Promise<MealPlanEntry> {
    const { data } = await this.client.post('/api/meal-plans/', entry);
    return data;
  }

  async updateMealPlanEntry(
    entryId: string,
    update: { meal_type?: string; date?: string; notes?: string; servings?: string; planned_servings?: number }
  ): Promise<MealPlanEntry> {
    const { data } = await this.client.put(`/api/meal-plans/${entryId}`, update);
    return data;
  }

  async deleteMealPlanEntry(entryId: string): Promise<{ message: string; id: string }> {
    const { data } = await this.client.delete(`/api/meal-plans/${entryId}`);
    return data;
  }

  async clearMealPlanDay(targetDate: string, mealType?: string): Promise<{ message: string; count: number }> {
    const { data } = await this.client.delete(`/api/meal-plans/day/${targetDate}`, {
      params: mealType ? { meal_type: mealType } : undefined,
    });
    return data;
  }

  async previewMealPlanGroceries(startDate: string, endDate: string): Promise<PlanGroceryReview> {
    const { data } = await this.client.post('/api/meal-plans/to-grocery/preview', { start_date: startDate, end_date: endDate });
    return data;
  }

  async addMealPlanToGrocery(startDate: string, endDate: string, review?: { preview_token: string; mutation_id: string; list_id: string; review: PlanGroceryReview; skip: number[]; only_missing: boolean }): Promise<{
    message: string;
    items_added: number;
    items_missing_amount: number;
  }> {
    const guard = this.recipeWriteGuard();
    const { data } = await this.client.post('/api/meal-plans/to-grocery', {
      ...review,
      start_date: startDate,
      end_date: endDate,
    }, { requestGuard: guard } as GuardedRequestConfig);
    guard();
    return data;
  }

  async copyMealPlanWeek(sourceWeek: string, targetWeek: string): Promise<{ message: string; entries_copied: number }> {
    const { data } = await this.client.post('/api/meal-plans/copy-week', null, {
      params: { source_week: sourceWeek, target_week: targetWeek },
    });
    return data;
  }

  // ============================================================
  // Text-to-Speech
  // ============================================================

  /** Generate speech audio while allowing callers to cancel obsolete playback. */
  async generateTTS(
    text: string,
    voice: string = 'nova',
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await this.client.post(
      '/api/tts',
      { text, voice },
      { responseType: 'blob', signal },
    );
    return response.data;
  }

  async getTTSVoices(): Promise<{
    voices: { id: string; name: string; description: string }[];
    default: string;
  }> {
    const { data } = await this.client.get('/api/tts/voices');
    return data;
  }

  // ============================================================
  // User Account
  // ============================================================

  async deleteAccount(): Promise<{
    message: string;
    deleted: { recipes: number };
    cleanup: {
      id: string;
      status: 'queued' | 'processing' | 'completed' | 'failed';
      clerk_accounts: number;
      storage_prefixes: number;
    };
  }> {
    const { data } = await this.client.delete('/api/users/me');
    return data;
  }
}

// Export singleton instance
export const api = ownerScopedApi(new ApiClient());

// Export base URL for debugging
export { API_BASE_URL, SHOW_DEVELOPER_TOOLS };

// Backward-compatible default export for older components
export default api;
