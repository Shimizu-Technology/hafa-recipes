import { useCallback, useEffect, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useIsFocused } from 'expo-router/react-navigation';

import { reportScreenDock } from '@/lib/bottomOverlay';

/**
 * For a bar a screen outside the tabs pins to the bottom of the window: the cook timer pill and toasts sit above it
 * while that screen shows. Give the bar `onLayout`; `height` is what a list under it has to clear.
 * `shown` is false while the screen is up without its bar.
 */
export function useScreenBar(shown = true) {
  const focused = useIsFocused();
  const [owner] = useState(() => ({}));
  const [measured, setHeight] = useState(0);
  const height = shown ? measured : 0;
  useEffect(() => {
    if (!focused) return undefined;
    reportScreenDock(owner, height, 'window');
    return () => reportScreenDock(owner, 0);
  }, [focused, owner, height]);
  const onLayout = useCallback((event: LayoutChangeEvent) => setHeight(Math.round(event.nativeEvent.layout.height)), []);
  return { height, onLayout };
}
