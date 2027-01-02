import { afterEach, describe, expect, it, vi } from 'vitest';
import { countVisits } from './analytics';
import { capturePageView, initPostHog } from './lib/posthog';

vi.mock('./lib/posthog', () => ({ initPostHog: vi.fn(() => true), capturePageView: vi.fn() }));

/** Just enough of a browser, still loading. */
function openPage(href: string) {
  const listeners = new Map<string, (event: unknown) => void>();
  vi.stubGlobal('window', {
    location: { href },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    requestIdleCallback: (callback: () => void) => callback(),
  });
  vi.stubGlobal('document', { readyState: 'loading' });
  return (type: string, event: unknown = {}) => listeners.get(type)?.(event);
}

describe('countVisits', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('counts once after the page has loaded, and again when Back restores it', async () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', 'phc_realKey123456');
    const fire = openPage('https://hafa-recipes.com/support');
    countVisits();
    expect(initPostHog).not.toHaveBeenCalled();

    fire('load');
    await vi.waitFor(() => expect(capturePageView).toHaveBeenCalledTimes(1));
    expect(capturePageView).toHaveBeenCalledWith('https://hafa-recipes.com/support');

    fire('pageshow', { persisted: false });
    expect(capturePageView).toHaveBeenCalledTimes(1);
    fire('pageshow', { persisted: true });
    expect(capturePageView).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a key', () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_PUBLIC_POSTHOG_KEY', '');
    const fire = openPage('https://hafa-recipes.com/');
    countVisits();
    fire('load');
    expect(initPostHog).not.toHaveBeenCalled();
  });
});
