import { useEffect } from 'react';
import { usePathname, useSegments } from 'expo-router';

import { captureUsageScreen } from '@/lib/usageAnalytics';

export function UsageAnalyticsScreenTracker() {
  const route = useSegments().join('/');
  // A new path can open another instance of the same route. Only the route
  // template, which contains no parameter values, goes to the analytics layer.
  const pathname = usePathname();
  useEffect(() => {
    captureUsageScreen(route);
  }, [route, pathname]);
  return null;
}
