import { resolvePostHogConfig } from './lib/posthogConfig';

/** Records one page view per page, once the page has loaded and the browser has a moment. */
export function countVisits() {
  if (!resolvePostHogConfig()) return;
  const start = async () => {
    const { capturePageView, initPostHog } = await import('./lib/posthog');
    if (!initPostHog()) return;
    const capture = () => capturePageView(window.location.href);
    capture();
    // The Back button can bring a page back without loading it again.
    window.addEventListener('pageshow', (event) => { if (event.persisted) capture(); });
  };
  const whenIdle = () => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(() => void start(), { timeout: 3000 });
    else setTimeout(() => void start(), 200);
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true });
}
