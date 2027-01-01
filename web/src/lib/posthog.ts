import posthog, { type CaptureResult, type PostHogConfig } from 'posthog-js';
import { resolvePostHogConfig, type PostHogEnv } from './posthogConfig';

export * from './posthogConfig';

export const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'code',
  'state',
  'auth',
  'email',
]);

export function redactUrl(rawUrl: string): string {
  const isRelative = rawUrl.startsWith('/');
  try {
    const parsed = isRelative
      ? new URL(rawUrl, 'https://redact.invalid')
      : new URL(rawUrl);

    const keysToRedact = new Set<string>();
    parsed.searchParams.forEach((_value, key) => {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        keysToRedact.add(key);
      }
    });

    for (const key of keysToRedact) {
      parsed.searchParams.set(key, 'REDACTED');
    }

    if (isRelative) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return parsed.toString();
  } catch {
    return rawUrl.split('?')[0] ?? rawUrl;
  }
}

/** $current_url, $referrer, $session_entry_url and any other address PostHog adds. */
function redactUrls<T extends Record<string, unknown>>(properties: T): T {
  return Object.fromEntries(
    Object.entries(properties).map(([name, value]) => [
      name,
      typeof value === 'string' && /^https?:/i.test(value) ? redactUrl(value) : value,
    ]),
  ) as T;
}

export function sanitizePostHogEvent(
  event: CaptureResult | null,
): CaptureResult | null {
  if (!event || !event.properties) {
    return event;
  }

  return {
    ...event,
    properties: redactUrls(event.properties),
    ...(event.$set && { $set: redactUrls(event.$set) }),
    ...(event.$set_once && { $set_once: redactUrls(event.$set_once) }),
  };
}

export function buildPostHogInitOptions(apiHost: string): Partial<PostHogConfig> {
  return {
    api_host: apiHost,
    capture_pageview: false,
    capture_pageleave: true,
    autocapture: true,
    disable_session_recording: false,
    session_recording: {
      maskAllInputs: true,
    },
    before_send: sanitizePostHogEvent,
    // PostHog also sends the first address someone arrived at, and the recording's address, outside before_send.
    get_current_url: redactUrl,
    mask_personal_data_properties: true,
    custom_personal_data_properties: [...SENSITIVE_QUERY_PARAMS],
  };
}

let initialized = false;

export function isPostHogInitialized(): boolean {
  return initialized;
}

export function initPostHog(env: PostHogEnv = import.meta.env): boolean {
  if (initialized) {
    return true;
  }

  const config = resolvePostHogConfig(env);
  if (!config) {
    return false;
  }

  posthog.init(config.apiKey, buildPostHogInitOptions(config.apiHost));
  initialized = true;
  return true;
}

export function capturePageView(url: string): void {
  if (!initialized) {
    return;
  }
  posthog.capture('$pageview', {
    $current_url: redactUrl(url),
  });
}

export function resetPostHogForTests(): void {
  initialized = false;
}
