import { beforeEach, describe, expect, it, vi } from 'vitest';
// Coupled intentionally to the installed Expo converter; recheck on SDK upgrades.
import { convertFormDataAsync } from '../node_modules/expo/src/winter/fetch/convertFormData';

const mocks = vi.hoisted(() => {
  const addBreadcrumb = vi.fn();
  const captureError = vi.fn();
  const captureMessage = vi.fn();
  const post = vi.fn(async (
    _endpoint: string,
    _body: unknown,
    _config?: unknown,
  ): Promise<{ data: Record<string, unknown> }> => ({ data: { success: true } }));
  return {
    platform: 'ios', fileSize: 0,
    client: {
      delete: vi.fn(),
      get: vi.fn(),
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
      },
      patch: vi.fn(),
      post,
      put: vi.fn(),
      request: vi.fn(),
    },
    addBreadcrumb,
    captureError,
    captureMessage,
    post,
  };
});

vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.platform; } } }));
vi.mock('expo-file-system', () => ({ File: class {
  constructor(public uri: string) {}
  get size() { return mocks.fileSize; }
  async bytes() { return new Uint8Array([1, 2, 3]); }
} }));

vi.mock('axios', () => ({
  default: { create: () => mocks.client },
}));
vi.mock('./apiConfig', () => ({ API_BASE_URL: 'https://api.example.test' }));
vi.mock('./sentry', () => ({
  addBreadcrumb: mocks.addBreadcrumb,
  captureError: mocks.captureError,
  captureMessage: mocks.captureMessage,
}));

class InspectableFormData {
  readonly fields: Array<{ name: string; value: unknown }> = [];

  append(name: string, value: unknown) {
    this.fields.push({ name, value });
  }
  *entries() {
    for (const { name, value } of this.fields) yield [name, value];
  }
}

import {
  api,
  AUTH_TOKEN_MAX_ATTEMPTS,
  AUTH_TOKEN_TIMEOUT_MS,
  AUTH_TOKEN_RETRY_DELAY_MS,
} from './api';

function uploadedFiles(formData: unknown, fieldName: string) {
  return (formData as InspectableFormData).fields
    .filter((field) => field.name === fieldName)
    .map((field) => field.value);
}

describe('recipe image multipart requests', () => {
  beforeEach(() => {
    mocks.platform = 'ios';
    mocks.post.mockClear();
    mocks.addBreadcrumb.mockClear();
    mocks.captureError.mockClear();
    mocks.captureMessage.mockClear();
    mocks.client.patch.mockReset();
    vi.stubGlobal('FormData', InspectableFormData);
  });

  it.each(['capture', 'manual'] as const)('checks the capture owner after delayed auth token lookup for %s saves', async (kind) => {
    let owner = 'owner-a';
    let finishToken!: (token: string) => void;
    api.setTokenGetter(() => new Promise<string>((resolve) => { finishToken = resolve; }));
    const transport = vi.fn(async (_url: string, _body: unknown) => ({ data: { id: 'recipe-a' } }));
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    const guard = () => { if (owner !== 'owner-a') throw new Error('Capture owner changed'); };
    if (kind === 'capture') {
      const requestInterceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
      mocks.post.mockImplementationOnce(async (url, body, config) => {
        await requestInterceptor({ ...(config as object), url, headers: {} });
        return transport(url, body);
      });
    }
    try {
      const request = kind === 'capture'
        ? api.saveCapturedRecipe({ extracted: { title: 'A' }, source_type: 'text', requestGuard: guard })
        : api.createManualRecipe({ title: 'A', ingredients: [], steps: [] }, null, guard);
      void request.catch(() => undefined);
      await Promise.resolve();
      owner = 'owner-b'; finishToken('account-b-token');
      await expect(request).rejects.toThrow('Capture owner changed');
      expect(transport).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
    } finally { api.setTokenGetter(null); }
  });

  it('sends a native manual photo through Expo multipart conversion without a fixed boundary header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'recipe-manual' }) });
    vi.stubGlobal('fetch', fetchMock);
    api.setTokenGetter(async () => 'owner-token');
    try {
      await api.createManualRecipe({ title: 'Kelaguen', ingredients: [], steps: [] }, 'file:///dish.JPG');
      const request = fetchMock.mock.calls[0][1];
      expect(request.headers).toEqual({ Authorization: 'Bearer owner-token' });
      const encoded = await convertFormDataAsync(request.body, 'native-boundary');
      const body = new TextDecoder().decode(encoded.body);
      expect(body).toContain('filename="dish.JPG"');
      expect(body).toContain('content-type: image/jpeg');
      expect(body).toContain('Kelaguen');
      const payloadOffset = body.indexOf('content-type: image/jpeg\r\n\r\n') + 'content-type: image/jpeg\r\n\r\n'.length;
      expect(Array.from(encoded.body.slice(payloadOffset, payloadOffset + 3))).toEqual([1, 2, 3]);
    } finally { api.setTokenGetter(null); }
  });

  it('sends the granular review contract on recipe edits without an image', async () => {
    mocks.client.patch.mockResolvedValueOnce({ data: { id: 'recipe-1' } });
    const edit = {
      title: 'Chicken Kelaguen',
      ingredients: [],
      steps: [],
      review_content_revision: 4,
      verified_paths: ['title', 'components.0.ingredients.0.quantity'],
    };

    await api.editRecipe('recipe-1', edit);

    expect(mocks.client.patch).toHaveBeenCalledWith('/api/recipes/recipe-1', edit, expect.objectContaining({ requestGuard: expect.any(Function), signal: expect.any(AbortSignal) }));
  });

  it.each([false, true])('checks an editor account after delayed auth (photo=%s)', async (photo) => {
    let owner = 'owner-a';
    let finishToken!: (token: string) => void;
    api.setTokenGetter(() => new Promise<string>((resolve) => { finishToken = resolve; }));
    const transport = vi.fn(async () => ({ data: { id: 'recipe-a' } }));
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    const guard = () => { if (owner !== 'owner-a') throw new Error('Editor account changed'); };
    const interceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
    mocks.client.patch.mockImplementationOnce(async (url, _body, config) => {
      await interceptor({ ...config, url, headers: {} });
      return transport();
    });
    try {
      const request = api.editRecipe('recipe-a', { title: 'A', ingredients: [], steps: [] }, photo ? 'file:///recipe.jpg' : null, guard);
      void request.catch(() => undefined);
      for (let tick = 0; tick < 20 && !finishToken; tick += 1) await Promise.resolve();
      owner = 'owner-b'; finishToken('new-account-token');
      await expect(request).rejects.toThrow('Editor account changed');
      expect(transport).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
    } finally { api.setTokenGetter(null); }
  });

  it.each(['clear', 'replace'] as const)('retires a held delete token when legacy auth callers %s credentials', async action => {
    let finishToken!: (token: string) => void;
    api.setAuthContext(() => new Promise<string>(resolve => { finishToken = resolve; }), 'owner-a');
    const admittedScope = api.getAuthScope();
    const guard = () => { if (api.getAuthScope() !== admittedScope) throw new Error('Root authentication changed'); };
    const transport = vi.fn(async () => ({ data: { id: 'recipe-a' } }));
    const interceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
    mocks.client.delete.mockImplementationOnce(async (url, config) => {
      await interceptor({ ...config, url, headers: {} }); return transport();
    });
    try {
      const pending = api.deleteRecipe('recipe-a', guard); void pending.catch(() => undefined);
      for (let tick = 0; tick < 20 && !finishToken; tick += 1) await Promise.resolve();
      api.setTokenGetter(action === 'clear' ? null : async () => 'unidentified-token');
      finishToken('held-owner-a-token');
      await expect(pending).rejects.toThrow('Root authentication changed');
      expect(transport).not.toHaveBeenCalled();
      expect(api.getAuthScope().userId).toBeNull();
      expect(api.getAuthScope()).not.toBe(admittedScope);
    } finally { api.setAuthContext(null, null); }
  });

  it('keeps root request authority across token refreshes but retires it at sign-out and account changes', () => {
    try {
      api.setAuthContext(async () => 'token-a', 'owner-a');
      const original = api.getAuthScope();
      api.setAuthContext(async () => 'refreshed-a', 'owner-a');
      expect(api.getAuthScope()).toBe(original);
      api.setAuthContext(null, null);
      expect(api.getAuthScope().userId).toBeNull();
      api.setAuthContext(async () => 'new-a', 'owner-a');
      expect(api.getAuthScope()).not.toBe(original);
      expect(api.getAuthScope().epoch).toBeGreaterThan(original.epoch);
      const signedInAgain = api.getAuthScope();
      api.setAuthContext(async () => 'token-b', 'owner-b');
      api.setAuthContext(async () => 'returned-a', 'owner-a');
      expect(api.getAuthScope()).not.toBe(signedInAgain);
    } finally { api.setAuthContext(null, null); }
  });

  it('checks the frozen delete account after delayed token lookup', async () => {
    let owner = 'owner-a';
    let finishToken!: (token: string) => void;
    api.setTokenGetter(() => new Promise<string>(resolve => { finishToken = resolve; }));
    const transport = vi.fn(async () => ({ data: { id: 'recipe-a' } }));
    const guard = () => { if (owner !== 'owner-a') throw new Error('Delete account changed'); };
    const interceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
    mocks.client.delete.mockImplementationOnce(async (url, config) => {
      await interceptor({ ...config, url, headers: {} }); return transport();
    });
    try {
      const request = api.deleteRecipe('recipe-a', guard); void request.catch(() => undefined);
      for (let tick = 0; tick < 20 && !finishToken; tick += 1) await Promise.resolve();
      owner = 'owner-b'; finishToken('new-account-token');
      await expect(request).rejects.toThrow('Delete account changed');
      expect(transport).not.toHaveBeenCalled();
    } finally { api.setTokenGetter(null); }
  });
  it('preserves review fields in image edits and surfaces structured stale-review errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'recipe-1' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({
          detail: {
            code: 'STALE_RECIPE_REVIEW',
            message: 'This recipe changed after review started. Reload it before saving.',
          },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const edit = {
      title: 'Chicken Kelaguen',
      ingredients: [],
      steps: [],
      review_content_revision: 4,
      verified_paths: ['title'],
    };

    api.setTokenGetter(async () => 'owner-token');
    try {
      await api.editRecipe('recipe-1', edit, 'file:///recipe.jpg');
      const request = fetchMock.mock.calls[0][1];
      const fields = (request.body as InspectableFormData).fields;
      expect(fields).toContainEqual({ name: 'recipe_data', value: JSON.stringify(edit) });

      await expect(api.editRecipe('recipe-1', edit, 'file:///recipe.jpg'))
        .rejects.toThrow('This recipe changed after review started. Reload it before saving.');
    } finally { api.setTokenGetter(null); }
  });

  it('preserves explicit shared-image metadata in the single-image OCR request', async () => {
    await api.extractRecipeFromImage({
      uri: 'file:///private/shared-image',
      fileName: 'shared-recipe.webp',
      mimeType: 'image/webp',
    }, 'Guam');

    expect(mocks.post).toHaveBeenCalledOnce();
    const [endpoint, formData, config] = mocks.post.mock.calls[0];
    expect(endpoint).toBe('/api/extract/ocr');
    expect(uploadedFiles(formData, 'image')).toMatchObject([{
      uri: 'file:///private/shared-image',
      name: 'shared-recipe.webp',
      type: 'image/webp',
    }]);
    expect((formData as InspectableFormData).fields).toContainEqual({ name: 'location', value: 'Guam' });
    expect(config).toMatchObject({
      headers: { 'Content-Type': false },
      timeout: 90_000,
    });
  });

  it('infers supported descriptors from URI-only single-image OCR requests', async () => {
    const cases = [
      ['file:///recipes/front.png', 'image/png'],
      ['file:///recipes/steps.GIF', 'image/gif'],
      ['file:///recipes/card.webp?cache=1', 'image/webp'],
      ['file:///recipes/photo.jpg', 'image/jpeg'],
    ] as const;

    for (const [uri, type] of cases) {
      await api.extractRecipeFromImage(uri);
    }

    expect(mocks.post).toHaveBeenCalledTimes(cases.length);
    expect(mocks.post.mock.calls.map(([, formData]) => uploadedFiles(formData, 'image')[0]))
      .toMatchObject([
        { uri: 'file:///recipes/front.png', name: 'front.png', type: 'image/png' },
        { uri: 'file:///recipes/steps.GIF', name: 'steps.GIF', type: 'image/gif' },
        { uri: 'file:///recipes/card.webp?cache=1', name: 'card.webp', type: 'image/webp' },
        { uri: 'file:///recipes/photo.jpg', name: 'photo.jpg', type: 'image/jpeg' },
      ]);
  });

  it('infers PNG, GIF, WebP, and JPEG descriptors in the multi-image OCR request', async () => {
    await api.extractRecipeFromMultipleImages([
      'file:///recipes/front.PNG?cache=1',
      'file:///recipes/steps.gif',
      'file:///recipes/card.webp',
      'file:///recipes/photo.jpeg',
    ], 'Saipan');

    expect(mocks.post).toHaveBeenCalledOnce();
    const [endpoint, formData, config] = mocks.post.mock.calls[0];
    expect(endpoint).toBe('/api/extract/ocr/multi');
    expect(uploadedFiles(formData, 'images')).toMatchObject([
      { uri: 'file:///recipes/front.PNG?cache=1', name: 'front.PNG', type: 'image/png' },
      { uri: 'file:///recipes/steps.gif', name: 'steps.gif', type: 'image/gif' },
      { uri: 'file:///recipes/card.webp', name: 'card.webp', type: 'image/webp' },
      { uri: 'file:///recipes/photo.jpeg', name: 'photo.jpeg', type: 'image/jpeg' },
    ]);
    expect((formData as InspectableFormData).fields).toContainEqual({ name: 'location', value: 'Saipan' });
    expect(config).toMatchObject({
      headers: { 'Content-Type': false },
      timeout: 180_000,
    });
  });

  it('preserves explicit metadata and infers from a provided filename in multi-image OCR', async () => {
    await api.extractRecipeFromMultipleImages([
      {
        uri: 'file:///private/no-extension',
        fileName: 'shared-card.png',
        mimeType: 'image/png',
      },
      {
        uri: 'file:///private/opaque-image',
        fileName: 'shared-steps.webp',
      },
    ]);

    const [, formData] = mocks.post.mock.calls[0];
    expect(uploadedFiles(formData, 'images')).toMatchObject([
      { uri: 'file:///private/no-extension', name: 'shared-card.png', type: 'image/png' },
      { uri: 'file:///private/opaque-image', name: 'shared-steps.webp', type: 'image/webp' },
    ]);
  });

  it('deletes large chat-image cleanup queues in bounded batches', async () => {
    mocks.post
      .mockResolvedValueOnce({ data: { deleted: 50 } })
      .mockResolvedValueOnce({ data: { deleted: 50 } })
      .mockResolvedValueOnce({ data: { deleted: 20 } });
    const imageUrls = Array.from(
      { length: 120 },
      (_, index) => `https://images.example/chat-${index}.jpg`,
    );

    const result = await api.deleteChatImages(imageUrls);

    expect(result).toEqual({ deleted: 120 });
    expect(mocks.post).toHaveBeenCalledTimes(3);
    expect(mocks.post.mock.calls.map(([, body]) => (
      body as { image_urls: string[] }
    ).image_urls.length)).toEqual([50, 50, 20]);
    expect(mocks.post.mock.calls.every(
      ([endpoint]) => endpoint === '/api/recipes/ai/delete-chat-images',
    )).toBe(true);
  });

  it('bounds token retries when Clerk returns no token', async () => {
    vi.useFakeTimers();
    const getToken = vi.fn(async () => null);
    api.setTokenGetter(getToken);
    const requestInterceptor = mocks.client.interceptors.request.use.mock.calls[0][0];

    try {
      const request = requestInterceptor({ url: '/api/chat/cooking', headers: {} });
      await vi.advanceTimersByTimeAsync(
        AUTH_TOKEN_RETRY_DELAY_MS * (AUTH_TOKEN_MAX_ATTEMPTS - 1),
      );
      await expect(request).resolves.toMatchObject({ headers: {} });
      expect(getToken).toHaveBeenCalledTimes(AUTH_TOKEN_MAX_ATTEMPTS);
    } finally {
      api.setTokenGetter(null);
      vi.useRealTimers();
    }
  });

  it('cancels promptly while Clerk token retrieval is still pending', async () => {
    const getToken = vi.fn(() => new Promise<string | null>(() => undefined));
    const controller = new AbortController();
    api.setTokenGetter(getToken);

    try {
      const request = api.streamChatCookingAssistant(
        'Stop before the request starts',
        [],
        undefined,
        undefined,
        controller.signal,
      );
      controller.abort();
      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      expect(getToken).toHaveBeenCalledOnce();
    } finally {
      api.setTokenGetter(null);
    }
  });

  it('does not report token retrieval cancellation as an API failure', async () => {
    const getToken = vi.fn(() => new Promise<string | null>(() => undefined));
    const controller = new AbortController();
    const requestInterceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
    const responseErrorInterceptor = mocks.client.interceptors.response.use.mock.calls[0][1];
    api.setTokenGetter(getToken);

    try {
      const request = requestInterceptor({
        url: '/api/chat/cooking',
        headers: {},
        signal: controller.signal,
      });
      controller.abort();
      const cancellation = await request.catch((error: unknown) => error);

      expect(cancellation).toMatchObject({ name: 'AbortError' });
      await expect(responseErrorInterceptor(cancellation)).rejects.toBe(cancellation);
      expect(mocks.addBreadcrumb).not.toHaveBeenCalled();
      expect(mocks.captureError).not.toHaveBeenCalled();
      expect(mocks.captureMessage).not.toHaveBeenCalled();
    } finally {
      api.setTokenGetter(null);
    }
  });

  it('does not report an expected chat image upload cancellation as an API failure', async () => {
    const controller = new AbortController();
    const responseErrorInterceptor = mocks.client.interceptors.response.use.mock.calls[0][1];
    const cancellation = {
      name: 'CanceledError',
      code: 'ERR_CANCELED',
      message: 'canceled',
      config: {
        method: 'post',
        signal: controller.signal,
        url: '/api/recipes/ai/upload-chat-image',
      },
    };
    mocks.post.mockImplementationOnce(async () => {
      controller.abort();
      return responseErrorInterceptor(cancellation);
    });

    await expect(api.uploadChatImage('base64-photo', controller.signal)).rejects.toBe(cancellation);
    expect(mocks.addBreadcrumb).not.toHaveBeenCalled();
    expect(mocks.captureError).not.toHaveBeenCalled();
    expect(mocks.captureMessage).not.toHaveBeenCalled();
  });

  it('passes cancellation through text-to-speech requests', async () => {
    const controller = new AbortController();

    await api.generateTTS('Read this response', 'nova', controller.signal);

    expect(mocks.post).toHaveBeenCalledWith(
      '/api/tts',
      { text: 'Read this response', voice: 'nova' },
      expect.objectContaining({ responseType: 'blob', signal: expect.any(AbortSignal) }),
    );
  });
});


describe('frozen recipe write authentication', () => {
  beforeEach(() => {
    mocks.client.patch.mockReset(); mocks.post.mockReset();
    mocks.platform = 'ios';
    vi.stubGlobal('FormData', InspectableFormData);
  });
  it.each(['image-edit', 'patch-edit', 'original-restore', 'version-restore'] as const)(
    'rejects a held %s token after credentials clear before the editor unmounts', async operation => {
      let finishToken!: (token: string) => void;
      api.setAuthContext(() => new Promise<string>(resolve => { finishToken = resolve; }), 'owner-a');
      const transport = vi.fn(async () => ({ data: { id: 'recipe-a' } }));
      const interceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
      const dispatch = async (url: string, _body: unknown, config: unknown) => {
        await interceptor({ ...(config as object), url, headers: {} }); return transport();
      };
      mocks.client.patch.mockImplementationOnce(dispatch); mocks.post.mockImplementationOnce(dispatch);
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'recipe-a' }) }); vi.stubGlobal('fetch', fetchMock);
      try {
        const request = operation === 'original-restore' ? api.restoreOriginalRecipe('recipe-a', () => {})
          : operation === 'version-restore' ? api.restoreRecipeVersion('recipe-a', 'version-a')
            : api.editRecipe('recipe-a', { title: 'A', ingredients: [], steps: [] }, operation === 'image-edit' ? 'file:///recipe.jpg' : null, () => {});
        void request.catch(() => undefined);
        for (let tick = 0; tick < 30 && !finishToken; tick++) await Promise.resolve();
        expect(finishToken).toBeTypeOf('function');
        api.setTokenGetter(null); finishToken('held-owner-a-token');
        await expect(request).rejects.toThrow('Authentication changed');
        expect(transport).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
      } finally { api.setAuthContext(null, null); mocks.post.mockReset(); }
    }
  );

  it('freezes image-edit authentication before asynchronous image conversion', async () => {
    mocks.platform = 'web';
    let finishImage!: (value: { ok: boolean; blob(): Promise<Blob> }) => void;
    const getToken = vi.fn(async () => 'replacement-token'); api.setAuthContext(getToken, 'owner-a');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'recipe-a' }) })
      .mockImplementationOnce(() => new Promise(resolve => { finishImage = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const request = api.editRecipe('recipe-a', { title: 'A', ingredients: [], steps: [] }, 'file:///recipe.jpg', () => {});
      void request.catch(() => undefined);
      for (let tick = 0; tick < 20 && !finishImage; tick++) await Promise.resolve();
      expect(finishImage).toBeTypeOf('function');
      api.setAuthContext(async () => 'b-token', 'owner-b'); api.setAuthContext(getToken, 'owner-a');
      finishImage({ ok: true, blob: async () => new Blob(['selected image'], { type: 'image/jpeg' }) });
      await expect(request).rejects.toThrow('Authentication changed');
      expect(getToken).not.toHaveBeenCalled(); expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('file:///recipe.jpg');
    } finally { api.setAuthContext(null, null); }
  });
});


describe('bounded multipart editor authentication', () => {
  it.each(['missing-getter', 'empty-token', 'rejected-token'] as const)('does not dispatch private recipe or image data after %s', async failure => {
    vi.useFakeTimers(); mocks.platform = 'ios'; vi.stubGlobal('FormData', InspectableFormData);
    const getter = failure === 'missing-getter' ? null
      : failure === 'empty-token' ? vi.fn(async () => null) : vi.fn(async () => { throw Error('Token unavailable'); });
    api.setAuthContext(getter, 'bounded-editor');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'recipe-a' }) }); vi.stubGlobal('fetch', fetchMock);
    try {
      const request = api.editRecipe('recipe-a', { title: 'Keep my private draft', ingredients: [], steps: [] }, 'file:///recipe.jpg', () => {});
      const outcome = request.then(value => ({ value }), error => ({ error }));
      await vi.runAllTimersAsync();
      expect(await outcome).toMatchObject({ error: { message: 'Sign in again before saving this recipe.' } });
      expect(fetchMock).not.toHaveBeenCalled();
      if (getter) expect(getter).toHaveBeenCalledTimes(AUTH_TOKEN_MAX_ATTEMPTS);
    } finally { api.setAuthContext(null, null); vi.useRealTimers(); }
  });

  it.each([false, true])('settles a hung image-edit token without dispatching retired authority (retired=%s)', async retired => {
    vi.useFakeTimers(); mocks.platform = 'ios'; vi.stubGlobal('FormData', InspectableFormData);
    const getToken = vi.fn(() => new Promise<string>(() => undefined));
    api.setAuthContext(getToken, 'bounded-editor');
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ detail: 'Not authenticated' }) });
    vi.stubGlobal('fetch', fetchMock); let outcome: unknown = 'pending';
    try {
      const request = api.editRecipe('recipe-a', { title: 'Keep my draft', ingredients: [], steps: [] }, 'file:///recipe.jpg', () => {});
      void request.then(() => { outcome = 'saved'; }, error => { outcome = (error as Error).message; });
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      expect(getToken).toHaveBeenCalledOnce();
      if (retired) api.setTokenGetter(null);
      await vi.advanceTimersByTimeAsync(AUTH_TOKEN_TIMEOUT_MS * AUTH_TOKEN_MAX_ATTEMPTS + AUTH_TOKEN_RETRY_DELAY_MS * (AUTH_TOKEN_MAX_ATTEMPTS - 1));
      expect(outcome).toBe(retired ? 'Authentication changed; reopen this recipe.' : 'Sign in again before saving this recipe.');
      expect(fetchMock).not.toHaveBeenCalled();
      if (!retired) {
        expect(getToken).toHaveBeenCalledTimes(AUTH_TOKEN_MAX_ATTEMPTS);
      }
    } finally { api.setAuthContext(null, null); vi.useRealTimers(); }
  });
  it('retries a timed-out editor token once, then ignores the late first result without a second upload', async () => {
    vi.useFakeTimers(); mocks.platform = 'ios'; vi.stubGlobal('FormData', InspectableFormData);
    let finishFirst!: (token: string) => void;
    const getToken = vi.fn().mockImplementationOnce(() => new Promise<string>(resolve => { finishFirst = resolve; }))
      .mockResolvedValue('current-token');
    api.setAuthContext(getToken, 'bounded-editor');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'recipe-a' }) }); vi.stubGlobal('fetch', fetchMock);
    let outcome: unknown = 'pending';
    try {
      const request = api.editRecipe('recipe-a', { title: 'A', ingredients: [], steps: [] }, 'file:///recipe.jpg', () => {});
      void request.then(value => { outcome = value; }, error => { outcome = error; });
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      await vi.advanceTimersByTimeAsync(AUTH_TOKEN_TIMEOUT_MS + AUTH_TOKEN_RETRY_DELAY_MS);
      expect(outcome).toEqual({ id: 'recipe-a' });
      expect(getToken).toHaveBeenCalledTimes(2); expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer current-token' });
      finishFirst('late-first-token'); await vi.advanceTimersByTimeAsync(AUTH_TOKEN_TIMEOUT_MS * AUTH_TOKEN_MAX_ATTEMPTS);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally { api.setAuthContext(null, null); vi.useRealTimers(); }
  });
});

it('cancels a guest Save if auth changes during token retry before transport', async () => {
  vi.useFakeTimers();
  const tokenA = vi.fn().mockResolvedValue(null);
  const tokenB = vi.fn().mockResolvedValue('token-b');
  const sent = vi.fn();
  const interceptor = mocks.client.interceptors.request.use.mock.calls[0][0];
  mocks.post.mockImplementationOnce(async (url, _body, config) => {
    await interceptor({ ...config as object, url, headers: {} }); sent(); return { data: { saved: true } };
  });
  api.setAuthContext(tokenA, 'owner-a');
  const pending = api.saveRecipe('recipe-a').then(() => null, error => error);
  await vi.advanceTimersByTimeAsync(1);
  api.setAuthContext(tokenB, 'owner-b');
  await vi.advanceTimersByTimeAsync(AUTH_TOKEN_RETRY_DELAY_MS);
  expect(await pending).toBeInstanceOf(Error);
  expect(tokenB).not.toHaveBeenCalled(); expect(sent).not.toHaveBeenCalled();
  api.setAuthContext(null, null); vi.useRealTimers();
});

it.each([413, 422])('exposes permanent original-page rejection %s without an endless upload retry', async status => {
  mocks.fileSize = 100;
  mocks.post.mockResolvedValueOnce({ data: { id: 'saved-recipe' } }).mockRejectedValueOnce({ response: { status } });
  await expect(api.saveCapturedRecipe({ extracted: {}, source_type: 'photo', original_pages: [{ uri: 'file:///a.jpg' }] }))
    .rejects.toMatchObject({ savedRecipeId: 'saved-recipe' });
});
it('checks combined original-page bytes before uploading a rejected 32 MB bundle', async () => {
  mocks.fileSize = 8 * 1024 * 1024; mocks.post.mockClear().mockResolvedValueOnce({ data: { id: 'saved-recipe' } });
  try {
    await expect(api.saveCapturedRecipe({ extracted: {}, source_type: 'photo', original_pages: [1, 2, 3, 4].map(n => ({ uri: `file:///${n}.jpg` })) }))
      .rejects.toMatchObject({ savedRecipeId: 'saved-recipe' });
    expect(mocks.post).toHaveBeenCalledOnce();
  } finally { mocks.fileSize = 0; }
});

it.each([200, 401, 503])('refreshes only an HTTP 401 (final status %i)', async (status) => {
  vi.stubGlobal('__DEV__', false);
  const first = status === 503 ? 503 : 401;
  const getToken = vi.fn().mockResolvedValueOnce('cached').mockResolvedValueOnce('fresh');
  const prepare = mocks.client.interceptors.request.use.mock.calls[0][0];
  const reject = mocks.client.interceptors.response.use.mock.calls[0][1];
  const config = { url: '/api/recipes/count', headers: {} };
  const rejection = (code: number) => ({ config, response: { status: code } });
  api.setTokenGetter(getToken);
  mocks.client.request.mockImplementation(async (retryConfig) => {
    await prepare(retryConfig);
    if (status === 401) return reject(rejection(401));
    return { data: { count: 1 } };
  });
  try {
    await prepare(config);
    const request = reject(rejection(first));
    if (status === 200) await expect(request).resolves.toEqual({ data: { count: 1 } });
    else await expect(request).rejects.toMatchObject({ response: { status } });
    expect(mocks.client.request).toHaveBeenCalledTimes(first === 401 ? 1 : 0);
    if (first === 401) {
      expect(getToken).toHaveBeenLastCalledWith({ skipCache: true });
      expect(config.headers).toEqual({ Authorization: 'Bearer fresh' });
    } else expect(getToken).toHaveBeenCalledTimes(1);
  } finally {
    api.setTokenGetter(null);
    mocks.client.request.mockReset();
    vi.unstubAllGlobals();
  }
});

describe.each(['create', 'edit'] as const)('multipart %s auth retry', (operation) => {
  const save = () => operation === 'create'
    ? api.createManualRecipe({ title: 'Recipe', ingredients: [], steps: [] }, 'file:///dish.JPG')
    : api.editRecipe('recipe-1', { title: 'Recipe', ingredients: [], steps: [] }, 'file:///dish.JPG');

  it.each(['success', 'unauthorized', 'null token', 'account change'] as const)('handles %s after a 401', async (outcome) => {
    const rejected = { status: 401, ok: false, json: vi.fn(async () => ({ detail: 'Session expired' })),
      body: { cancel: vi.fn(async () => undefined) } };
    const accepted = { status: 200, ok: true, json: async () => ({ id: 'recipe-1' }) };
    const fetchMock = vi.fn().mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce(outcome === 'success' ? accepted : rejected);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('FormData', InspectableFormData);
    const getToken = vi.fn(async (options?: { skipCache: boolean }) => {
      if (!options?.skipCache) return 'cached';
      if (outcome === 'account change') api.setAuthContext(async () => 'other-account', 'owner-b');
      return outcome === 'null token' ? null : 'fresh';
    });
    api.setAuthContext(getToken, 'owner-a');
    try {
      const request = save();
      if (outcome === 'success') await expect(request).resolves.toEqual({ id: 'recipe-1' });
      else if (outcome === 'account change') await expect(request).rejects.toThrow('Authentication changed');
      else await expect(request).rejects.toThrow('Session expired');
      expect(getToken).toHaveBeenLastCalledWith({ skipCache: true });
      const replayed = outcome === 'success' || outcome === 'unauthorized';
      expect(fetchMock).toHaveBeenCalledTimes(replayed ? 2 : 1);
      if (replayed) {
        const [first, second] = fetchMock.mock.calls;
        expect(second[0]).toBe(first[0]);
        expect(second[1].body).toBe(first[1].body);
        expect(second[1].headers.get('Authorization')).toBe('Bearer fresh');
        expect(rejected.body.cancel).toHaveBeenCalledOnce();
      }
    } finally {
      api.setAuthContext(null, null);
      vi.unstubAllGlobals();
    }
  });
});
