import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  client: {
    delete: vi.fn(),
    get: vi.fn(async (_url: string, _config?: unknown) => ({ data: { items: [] } })),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    patch: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
  addBreadcrumb: vi.fn(),
  captureError: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-file-system', () => ({ File: class {} }));
vi.mock('axios', () => ({ default: { create: () => mocks.client } }));
vi.mock('./apiConfig', () => ({ API_BASE_URL: 'https://api.example.test' }));
vi.mock('./sentry', () => ({
  addBreadcrumb: mocks.addBreadcrumb,
  captureError: mocks.captureError,
  captureMessage: mocks.captureMessage,
}));

import { api, getSafeApiErrorCode } from './api';

vi.stubGlobal('__DEV__', false);

const responseErrorHandler = () =>
  mocks.client.interceptors.response.use.mock.calls[0][1] as (error: unknown) => Promise<never>;

const privateBody = { detail: { code: 'recipe_invalid', message: 'Grandma secret: 2 cups of love' } };

describe('API error telemetry', () => {
  beforeEach(() => {
    mocks.captureError.mockClear();
    mocks.captureMessage.mockClear();
  });

  it('extracts only short machine-readable error codes', () => {
    expect(getSafeApiErrorCode(privateBody)).toBe('recipe_invalid');
    expect(getSafeApiErrorCode({ code: 'rate_limited' })).toBe('rate_limited');
    expect(getSafeApiErrorCode({ detail: 'free text with user content' })).toBeUndefined();
    expect(getSafeApiErrorCode({ code: 'has spaces and user text' })).toBeUndefined();
    expect(getSafeApiErrorCode(undefined)).toBeUndefined();
  });

  it.each([
    [500, 'captureError'],
    [422, 'captureMessage'],
  ] as const)('reports %s errors without the response body', async (status, reporter) => {
    const error = { message: 'Request failed', config: { url: '/api/recipes/x', method: 'post' }, response: { status, data: privateBody } };
    await expect(responseErrorHandler()(error)).rejects.toBe(error);
    const call = mocks[reporter].mock.calls[0];
    const context = call[call.length - 1] as { extra: Record<string, unknown> };
    expect(context.extra).toEqual({ status, errorCode: 'recipe_invalid' });
    expect(JSON.stringify(context)).not.toContain('Grandma secret');
  });
});

describe('extraction job lookup requests', () => {
  it('looks up an exact extraction key including cancelled jobs without changing default history', async () => {
    const idempotencyKey = 'share:exact key+/?';
    await api.getExtractionJobs({ limit: 1, includeCancelled: true, jobKind: 'extract', idempotencyKey });
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/jobs', expect.objectContaining({ params: {
      limit: 1, active_only: undefined, include_cancelled: true, job_kind: 'extract', idempotency_key: idempotencyKey,
    } }));
    await api.getExtractionJobs();
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/jobs', expect.objectContaining({ params: {
      limit: 8, active_only: undefined, include_cancelled: undefined, job_kind: undefined, idempotency_key: undefined,
    } }));
  });
});

describe('search requests', () => {
  it('sends the requested library ownership scope without changing legacy callers', async () => {
    await api.searchRecipes('adobo', 20, 20, 'website', 'quick', ['dinner'], undefined, 'saved');
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/recipes/search', expect.objectContaining({
      params: expect.objectContaining({ ownership: 'saved', offset: 20, source_type: 'website', tags: 'dinner' }),
    }));
    await api.searchRecipes('adobo');
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/recipes/search', expect.objectContaining({
      params: expect.objectContaining({ ownership: undefined }),
    }));
  });
  it('pass the React Query abort signal to the transport', async () => {
    const controller = new AbortController();
    await api.searchPublicRecipes('adobo', 20, 0, undefined, undefined, undefined, undefined, undefined, controller.signal);
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/recipes/discover/search', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    await api.searchRecipes('adobo', 20, 0, undefined, undefined, undefined, controller.signal);
    expect(mocks.client.get).toHaveBeenLastCalledWith('/api/recipes/search', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
});

describe('random recipe requests', () => {
  it('omits scope for the default request and sends library scope when requested', async () => {
    const endpoint = '/api/recipes/discover/random';
    await api.getRandomRecipe();
    const [defaultUrl, defaultConfig] = mocks.client.get.mock.lastCall!;
    expect(defaultUrl).toBe(endpoint);
    expect(defaultConfig).toHaveProperty('params');
    expect((defaultConfig as { params: unknown }).params).toStrictEqual({
      meal_type: undefined, source_type: undefined,
    });

    await api.getRandomRecipe('dinner', 'manual', 'library');
    expect(mocks.client.get).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({
      params: { meal_type: 'dinner', source_type: 'manual', scope: 'library' },
    }));
  });
});
