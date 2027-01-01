// Kept apart from posthog-js, so a build without a key never downloads it.
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';

const PLACEHOLDER_KEY_PATTERNS = [
  /^phc_your/i,
  /^phc_placeholder/i,
  /^phc_example/i,
  /^phc_test_placeholder/i,
  /^phc_\.{3,}$/i,
  /^phc_x+$/i,
  /^your[_-]/i,
  /placeholder/i,
  /^changeme$/i,
  /^replace[_-]?me$/i,
  /^<.*>$/,
];

export interface PostHogEnv {
  VITE_PUBLIC_POSTHOG_KEY?: string;
  VITE_PUBLIC_POSTHOG_HOST?: string;
  VITE_ENABLE_ANALYTICS_IN_DEV?: string;
  PROD?: boolean;
}

export interface ResolvedPostHogConfig {
  apiKey: string;
  apiHost: string;
}

export function isPlaceholderPostHogKey(key: string | undefined): boolean {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    return true;
  }
  return PLACEHOLDER_KEY_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function resolvePostHogConfig(
  env: PostHogEnv = import.meta.env,
): ResolvedPostHogConfig | null {
  const apiKey = env.VITE_PUBLIC_POSTHOG_KEY?.trim() ?? '';
  if (isPlaceholderPostHogKey(apiKey)) {
    return null;
  }

  const enabled = Boolean(env.PROD) || env.VITE_ENABLE_ANALYTICS_IN_DEV === 'true';
  if (!enabled) {
    return null;
  }

  const apiHost = env.VITE_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;
  return { apiKey, apiHost };
}
