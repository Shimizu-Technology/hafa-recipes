import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostHogOptions } from 'posthog-react-native';

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<void>>(),
  init: vi.fn<(key: string, options: PostHogOptions) => void>(),
  capture: vi.fn(),
  identify: vi.fn(),
  optIn: vi.fn(),
  optOut: vi.fn(),
  ready: vi.fn<() => Promise<void>>(),
  setPersistedProperty: vi.fn(),
  fetch: vi.fn(),
  storage: { getItem: vi.fn<() => Promise<string | null>>(), setItem: vi.fn() },
  platform: { OS: 'ios' },
  client: undefined as import('posthog-react-native').PostHog | undefined,
}));

vi.mock('react-native', () => ({ Platform: mocks.platform }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: mocks.storage }));

async function flushCapture() {
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.platform.OS = 'ios';
  mocks.client = undefined;
  mocks.ready.mockResolvedValue(undefined);
  mocks.load.mockResolvedValue(undefined);
  vi.doMock('posthog-react-native', async () => {
    await mocks.load();
    return {
      PostHogPersistedProperty: { Queue: 'queue' },
      default: class {
        optedOut = true;
        capture = mocks.capture;
        identify = mocks.identify;
        optIn = mocks.optIn;
        optOut = mocks.optOut;
        ready = mocks.ready;
        setPersistedProperty = mocks.setPersistedProperty;
        fetch(...args: unknown[]) {
          return mocks.fetch(...args);
        }

        constructor(key: string, options: PostHogOptions) {
          mocks.init(key, options);
          mocks.client = this as unknown as typeof mocks.client;
        }
      },
    };
  });

  mocks.storage.getItem.mockResolvedValue(null);
  mocks.storage.setItem.mockResolvedValue(undefined);
  vi.stubGlobal('__DEV__', false);
  vi.stubEnv('EXPO_PUBLIC_APP_ENV', 'production');
  vi.stubEnv('EXPO_PUBLIC_POSTHOG_KEY', 'phc_test_fixture');
});

afterEach(() => {
  vi.doUnmock('posthog-react-native');
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Recipes usage analytics', () => {
  it.each([
    { environment: 'production', dev: true, platform: 'ios' },
    { environment: 'development', dev: false, platform: 'ios' },
    { environment: 'preview', dev: false, platform: 'android' },
    { environment: 'production', dev: false, platform: 'web' },
  ])('does not initialize for $environment, dev=$dev, $platform', async ({ environment, dev, platform }) => {
    vi.stubEnv('EXPO_PUBLIC_APP_ENV', environment);
    vi.stubGlobal('__DEV__', dev);
    mocks.platform.OS = platform;
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('recipe/[id]');
    await flushCapture();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.storage.getItem).not.toHaveBeenCalled();
  });

  it.each([undefined, '   '])('does nothing when the project key is missing (%s)', async (key) => {
    vi.stubEnv('EXPO_PUBLIC_POSTHOG_KEY', key);
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageAction('cook_mode_started');
    await flushCapture();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('waits for the saved preference and honors opt-out before initialization', async () => {
    let resolvePreference!: (value: string) => void;
    mocks.storage.getItem.mockReturnValue(new Promise(resolve => { resolvePreference = resolve; }));
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('recipe/[id]');
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.init).not.toHaveBeenCalled();
    resolvePreference('false');
    await flushCapture();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('rechecks consent when an opt-out happens during SDK loading', async () => {
    let finishLoad!: () => void;
    mocks.load.mockReturnValue(new Promise(resolve => { finishLoad = resolve; }));
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('recipe/[id]');
    await vi.waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());

    await analytics.setUsageAnalyticsPreference(false);
    finishLoad();
    await flushCapture();

    expect(mocks.init).not.toHaveBeenCalled();
    expect(mocks.capture).not.toHaveBeenCalled();
  });

  it('defaults on in a production app with anonymous US capture and no recording or automatic events', async () => {
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('recipe/[id]');
    analytics.captureUsageAction('cook_mode_started');
    await flushCapture();
    expect(mocks.init).toHaveBeenCalledExactlyOnceWith('phc_test_fixture', expect.objectContaining({
      host: 'https://us.i.posthog.com',
      persistence: 'file',
      customStorage: mocks.storage,
      personProfiles: 'never',
      disableGeoip: true,
      enableSessionReplay: false,
      captureAppLifecycleEvents: false,
      capturePushNotificationOpened: false,
      capturePushNotificationSubscriptions: false,
      disableRemoteFeatureFlags: true,
      errorTracking: { autocapture: false },
    }));
    expect(mocks.capture.mock.calls).toEqual([
      ['$screen', { $screen_name: 'recipe' }],
      ['cook_mode_started', undefined],
    ]);
    expect(mocks.identify).not.toHaveBeenCalled();
  });

  it('allows only route templates, named actions, approved device fields and privacy controls', async () => {
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('recipe/[id]');
    analytics.captureUsageScreen('recipe/private-id?query=private-text');
    analytics.captureUsageAction('cook_mode_started');
    // @ts-expect-error Unknown actions must be rejected at runtime too.
    analytics.captureUsageAction('$autocapture');
    await flushCapture();
    expect(mocks.capture).toHaveBeenCalledTimes(2);

    const filter = mocks.init.mock.calls[0][1].before_send;
    if (typeof filter !== 'function') throw new Error('Missing event filter');
    const noisyEvent = {
      uuid: 'sdk-event-id',
      event: '$screen',
      properties: {
        $screen_name: 'recipe', $device_model: 'Phone', $device_type: 'Mobile',
        $os_name: 'iOS', $os_version: '26', $app_version: '3.0', $locale: 'en-US',
        $lib: 'sdk', $screen_width: 400, $session_id: 'session', $device_id: 'device',
        $device_name: 'Personal phone', $timezone: 'Pacific/Guam',
        $current_url: 'https://example.test/recipes/123', title: 'Private recipe',
        ingredients: ['Flour'], search: 'Private search', $process_person_profile: true,
      },
      $set: { name: 'Private name' },
      $set_once: { name: 'Private name' },
    };
    expect(filter(noisyEvent)).toEqual({
      uuid: 'sdk-event-id',
      event: '$screen',
      timestamp: undefined,
      properties: {
        $screen_name: 'recipe', $device_model: 'Phone', $device_type: 'Mobile',
        $os_name: 'iOS', $os_version: '26', $app_version: '3.0', $locale: 'en-US',
        $geoip_disable: true, $process_person_profile: false,
      },
      options: { process_person_profile: false },
    });
    const action = filter({ ...noisyEvent, event: 'cook_mode_started' });
    expect(action?.properties).not.toHaveProperty('$screen_name');
    expect(filter({ ...noisyEvent, event: '$autocapture' })).toBeNull();
    expect(filter({ ...noisyEvent, properties: { $screen_name: 'recipe/private-id' } })).toBeNull();
  });

  it('opts out the active SDK, drops its queue, blocks transport and allows capture after opting back in', async () => {
    const analytics = await import('./usageAnalytics');
    analytics.captureUsageScreen('settings');
    await flushCapture();
    const captureUrl = 'https://us.i.posthog.com/i/v1/analytics/events';
    const request = { method: 'POST' as const, headers: {} };
    await mocks.client!.fetch(captureUrl, request);
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(captureUrl, request);
    await mocks.client!.reloadRemoteConfigAsync();
    await mocks.client!.fetch('https://us.i.posthog.com/flags/', request);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    const off = analytics.setUsageAnalyticsPreference(false);
    analytics.captureUsageAction('cook_mode_started');
    expect((await mocks.client!.fetch(captureUrl, request)).status).toBe(204);
    await off;
    await flushCapture();
    expect(mocks.storage.setItem).toHaveBeenCalledWith('recipes:share-usage-analytics', 'false');
    expect(mocks.optOut).toHaveBeenCalledOnce();
    expect(mocks.setPersistedProperty).toHaveBeenCalledWith('queue', null);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    await analytics.setUsageAnalyticsPreference(true);
    analytics.captureUsageAction('cook_mode_started');
    await flushCapture();
    expect(mocks.optIn).toHaveBeenCalledTimes(2);
    expect(mocks.capture).toHaveBeenLastCalledWith('cook_mode_started', undefined);
    expect(mocks.identify).not.toHaveBeenCalled();
  });
});
