import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import { capturePageView, initPostHog } from '../lib/posthog';

/** Starts analytics, then records one page view. Every link is a full page load, so each page records its own. */
export function PostHogProvider({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    initPostHog();
  }, []);

  useEffect(() => {
    const capture = () => capturePageView(window.location.href);
    // The Back button can bring a page back without loading it again.
    const captureRestored = (event: PageTransitionEvent) => { if (event.persisted) capture(); };
    capture();
    window.addEventListener('pageshow', captureRestored);
    return () => window.removeEventListener('pageshow', captureRestored);
  }, []);

  return <>{children}</>;
}
