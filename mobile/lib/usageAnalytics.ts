import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import type { PostHog, PostHogOptions } from 'posthog-react-native';

const HOST = 'https://us.i.posthog.com';
const CAPTURE_URL = `${HOST}/i/v1/analytics/events`;
const PREFERENCE_KEY = 'recipes:share-usage-analytics';

const ROUTES = {
  '(auth)/sign-in': 'sign-in',
  '(auth)/sign-up': 'sign-up',
  '(auth)/forgot-password': 'forgot-password',
  '(auth)/recover-account': 'recover-account',
  '(tabs)/discover': 'discover',
  '(tabs)/grocery': 'grocery',
  '(tabs)/planner': 'planner',
  '(tabs)/recipes': 'recipes',
  '': 'import',
  'add-recipe': 'add-recipe',
  'collection/[id]': 'collection',
  collections: 'collections',
  'cook-mode/[id]': 'cook-mode',
  'edit-capture': 'edit-capture',
  'edit-recipe/[id]': 'edit-recipe',
  'grocery/join/[code]': 'grocery-join',
  history: 'history',
  'ingredient-search': 'ingredient-search',
  'ocr-review': 'ocr-review',
  'offline-recipes': 'offline-recipes',
  pantry: 'pantry',
  'paste-recipe': 'paste-recipe',
  'r/[key]': 'shared-recipe',
  'recipe-source-pages': 'recipe-source-pages',
  'recipe/[id]': 'recipe',
  safety: 'safety',
  search: 'search',
  settings: 'settings',
  'sharing-links': 'sharing-links',
} as const;

const SCREEN_NAMES: ReadonlySet<unknown> = new Set(Object.values(ROUTES));
const ACTIONS = ['recipe_url_import_queued', 'cook_mode_started', 'surprise_recipe_opened'] as const;
type Action = typeof ACTIONS[number];
const ACTION_NAMES: ReadonlySet<unknown> = new Set(ACTIONS);

const DEVICE_PROPERTIES = [
  '$device_type', '$device_model', '$os_name', '$os_version', '$app_version', '$locale',
] as const;

let enabled = false;
let preference: Promise<boolean> | undefined;
let consentRevision = 0;
let sdkModule: Promise<typeof import('posthog-react-native')> | undefined;
let client: ReturnType<typeof createClient> | undefined;
let clientReady: Promise<void> | undefined;

export function loadUsageAnalyticsPreference() {
  const revision = consentRevision;
  preference ??= AsyncStorage.getItem(PREFERENCE_KEY).then((saved) => {
    if (revision === consentRevision) enabled = saved === null || saved === 'true';
    return enabled;
  }, () => false);
  return preference;
}

export async function setUsageAnalyticsPreference(next: boolean) {
  consentRevision += 1;
  enabled = false;
  const saved = savePreference(next);
  // Block capture while storage and the SDK update the preference.
  preference = saved.then(() => next, () => false);
  await saved;

  if (next && client) {
    await clientReady;
    await client.optIn();
  }
  enabled = next;
}

async function savePreference(next: boolean) {
  // Discard queued events before committing a durable opt-out.
  try {
    if (!next && client) await optOut(client);
  } finally {
    await AsyncStorage.setItem(PREFERENCE_KEY, String(next));
  }
}

async function optOut(instance: NonNullable<typeof client>) {
  await instance.ready();
  // The SDK opt-out stops capture but can retain events already in its queue.
  instance.discardQueue();
  await instance.optOut();
}

function deviceProperties(source: Record<string, unknown>) {
  const safe: Record<string, string> = {};
  for (const key of DEVICE_PROPERTIES) {
    const value = source[key];
    if (typeof value === 'string') safe[key] = value;
  }
  return safe;
}

const beforeSend: NonNullable<PostHogOptions['before_send']> = (event) => {
  if (!enabled || !event) return null;
  const screen = event.properties?.$screen_name;
  const isScreen = event.event === '$screen' && typeof screen === 'string' && SCREEN_NAMES.has(screen);
  if (!isScreen && !ACTION_NAMES.has(event.event)) return null;

  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: {
      ...deviceProperties(event.properties ?? {}),
      ...(isScreen ? { $screen_name: screen } : {}),
      $geoip_disable: true,
      $process_person_profile: false,
    },
    options: { process_person_profile: false },
  };
};

function createClient(key: string, sdk: typeof import('posthog-react-native')) {
  const { default: PostHogClient, PostHogPersistedProperty } = sdk;
  class RecipesPostHog extends PostHogClient {
    discardQueue() {
      this.setPersistedProperty(PostHogPersistedProperty.Queue, null);
    }

    override async reloadRemoteConfigAsync() {
      // React Native's SDK always loads remote config at startup.
      return undefined;
    }

    override async fetch(...args: Parameters<PostHog['fetch']>) {
      // Check again at the network boundary, including delayed sends and retries.
      if (!enabled || args[0] !== CAPTURE_URL || args[1].method !== 'POST') {
        return new Response(null, { status: 204 });
      }
      return super.fetch(...args);
    }
  }

  return new RecipesPostHog(key, {
    host: HOST,
    persistence: 'file',
    customStorage: AsyncStorage,
    defaultOptIn: false,
    personProfiles: 'never',
    disableGeoip: true,
    captureAppLifecycleEvents: false,
    enableSessionReplay: false,
    disableRemoteFeatureFlags: true,
    preloadFeatureFlags: false,
    disableSurveys: true,
    setDefaultPersonProperties: false,
    capturePushNotificationSubscriptions: false,
    capturePushNotificationOpened: false,
    rageClickConfig: { enabled: false },
    errorTracking: { autocapture: false },
    // In this SDK version the Expo device peer populates $device_name
    // from modelName. Send it only as the device model.
    customAppProperties: ({ $device_name: model, ...properties }) =>
      deviceProperties({ ...properties, $device_model: model }),
    before_send: beforeSend,
  });
}

function capture(event: '$screen' | Action, screen?: string) {
  const key = process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim();
  if (process.env.EXPO_PUBLIC_APP_ENV !== 'production' || __DEV__ ||
      (Platform.OS !== 'ios' && Platform.OS !== 'android') || !key?.startsWith('phc_')) return;

  const revision = consentRevision;
  void (async () => {
    if (!(await loadUsageAnalyticsPreference()) || !enabled || revision !== consentRevision) return;
    if (!client) {
      sdkModule ??= import('posthog-react-native');
      const sdk = await sdkModule;
      if (!enabled || revision !== consentRevision) return;

      // Other captures may have initialized the client while this import was pending.
      if (!client) {
        const instance = createClient(key, sdk);
        client = instance;
        clientReady = instance.ready().then(async () => {
          if (enabled && instance.optedOut) await instance.optIn();
        });
      }
    }
    await clientReady;
    if (enabled && revision === consentRevision) {
      client.capture(event, screen === undefined ? undefined : { $screen_name: screen });
    }
  })().catch(() => {
    // Analytics is optional and must never interrupt a recipe action.
  });
}

export function captureUsageScreen(route: string) {
  if (Object.hasOwn(ROUTES, route)) capture('$screen', ROUTES[route as keyof typeof ROUTES]);
}

export function captureUsageAction(action: Action) {
  if (ACTION_NAMES.has(action)) capture(action);
}
