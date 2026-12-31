/**
 * App-wide toast host. Mount once near the root; call `showToast` from
 * `@/lib/toast` anywhere to confirm an action without interrupting the user.
 */

import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, TouchableOpacity, useWindowDimensions, View as RNView } from 'react-native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { useSegments } from 'expo-router';
import { useAuth } from '@clerk/expo';

import { PINNED_TEXT_SCALE, Text, TextScaleContext } from '@/components/Themed';
import Colors, { fontFamily, fontSize, radius, shadows, spacing } from '@/constants/Colors';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { useCookTimerRunning } from '@/contexts/TimerContext';
import { showsAskPill } from '@/lib/askPill';
import {
  ASK_PILL_HEIGHT,
  DOCKED_TIMER_HEIGHT,
  OVERLAY_GAP,
  cookTimerPlacement,
  isTabRoute,
  overlayBottom,
  useRecipeWithoutPhoto,
  useScreenDockHeight,
  useTabScreenBottomInset,
} from '@/lib/bottomOverlay';
import {
  getToast,
  hideToast,
  runToastAction,
  setToastScreenReaderEnabled,
  subscribeToast,
  toastAnnouncement,
  type ToastState,
} from '@/lib/toast';

const ENTER_MS = 220;
const EXIT_MS = 160;
const OFFSET_Y = 12;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/** Outside the tabs, clears cook mode's step controls so the toast never covers a primary action. */
const BOTTOM_CLEARANCE = 80;

// One dark surface in both appearances keeps the toast distinct from cream cards and photos.
// It sits a shade above dark mode's own cards, with an edge, so it doesn't melt into them.
const surface = Colors.dark;

export { showToast, hideToast } from '@/lib/toast';

/**
 * `announce={false}` for a second host inside a native Modal, which draws above the root host;
 * the root host still announces, so VoiceOver hears each toast once.
 */
export function ToastHost({ announce = true }: { announce?: boolean } = {}) {
  const toast = useSyncExternalStore(subscribeToast, getToast, getToast);
  const [shown, setShown] = useState<ToastState | null>(toast);
  const reduceMotion = useReduceMotion();
  const appScale = useContext(TextScaleContext);
  // Beside a large action the message has no room and breaks into single letters, so the action goes under it.
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale * appScale >= (width < 360 ? 1.2 : 1.35);
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const inTabs = isTabRoute(segments);
  const { isSignedIn } = useAuth();
  const tabInset = useTabScreenBottomInset();
  const dock = useScreenDockHeight(inTabs ? 'tab' : 'window');
  const timerRunning = useCookTimerRunning();
  const timer = cookTimerPlacement({ running: timerRunning, segments, withoutPhoto: useRecipeWithoutPhoto() });
  const timerRoom = DOCKED_TIMER_HEIGHT + OVERLAY_GAP;
  const askPill = showsAskPill(segments, Boolean(isSignedIn));
  const place = { inTabs, tabInset, windowInset: insets.bottom, dock };
  const bottom = Math.max(
    overlayBottom({ ...place, clearance: BOTTOM_CLEARANCE,
      stacked: (timer === 'dock' ? timerRoom : 0) + (askPill ? ASK_PILL_HEIGHT + OVERLAY_GAP : 0) }),
    timer === 'bottom' ? overlayBottom({ ...place, clearance: OVERLAY_GAP, stacked: timerRoom }) : 0,
  );
  const progress = useSharedValue(0);

  // Action toasts wait for screen reader users instead of timing out.
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then((enabled) => { if (active) setToastScreenReaderEnabled(enabled); })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setToastScreenReaderEnabled);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (toast) {
      setShown(toast);
      progress.value = withTiming(1, { duration: ENTER_MS, easing: EASE_OUT });
      if (announce && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(toastAnnouncement(toast));
      return;
    }
    progress.value = withTiming(0, { duration: EXIT_MS, easing: EASE_OUT }, (finished) => {
      if (finished) runOnJS(setShown)(null);
    });
    // Re-announce only for a new toast, not when its persistence changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast?.id, progress]);

  useEffect(() => {
    if (toast) setShown(toast);
  }, [toast]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: reduceMotion ? 0 : (1 - progress.value) * OFFSET_Y }],
  }), [reduceMotion]);

  if (!shown) return null;
  const icon = shown.tone === 'success'
    ? { name: 'checkmark-circle' as const, color: surface.success }
    : shown.tone === 'error'
      ? { name: 'alert-circle' as const, color: surface.error }
      : null;

  return (
    <RNView pointerEvents="box-none" style={[styles.container, { bottom }]}>
      <Animated.View
        accessibilityLiveRegion={announce ? 'polite' : 'none'}
        style={[
          styles.toast,
          { backgroundColor: surface.surface2, borderColor: surface.chipBorder, shadowColor: surface.shadowColor },
          stacked && styles.stacked,
          { paddingRight: shown.actionLabel && !stacked ? spacing.xs : spacing.md },
          animatedStyle,
        ]}
      >
        <RNView style={[styles.row, !stacked && styles.fill]}>
          {icon && <Ionicons name={icon.name} size={20} color={icon.color} />}
          {/* No line cap: callers keep copy short, and the text size cap bounds the height. */}
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.message, { color: surface.text }]}>
            {shown.message}
          </Text>
        </RNView>
        {(shown.actionLabel || shown.persistent) && <RNView style={[styles.row, stacked && styles.actionsStacked]}>
          {shown.actionLabel && (
            <TouchableOpacity
              style={styles.action}
              onPress={() => runToastAction(shown.id)}
              accessibilityRole="button"
              accessibilityLabel={shown.actionLabel}
              hitSlop={{ top: 4, bottom: 4 }}
            >
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.actionText, { color: surface.actionText }]}>{shown.actionLabel}</Text>
            </TouchableOpacity>
          )}
          {shown.persistent && (
            <TouchableOpacity
              style={styles.action}
              onPress={() => hideToast(shown.id)}
              accessibilityRole="button"
              accessibilityLabel="Dismiss"
            >
              <Ionicons name="close" size={20} color={surface.textSecondary} />
            </TouchableOpacity>
          )}
        </RNView>}
      </Animated.View>
    </RNView>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    alignItems: 'center',
    zIndex: 1000,
  },
  toast: {
    width: '100%',
    maxWidth: 560,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    ...shadows.medium,
  },
  message: {
    flex: 1,
    paddingVertical: spacing.sm,
    fontSize: fontSize.md,
    fontFamily: fontFamily.medium, fontWeight: '500',
    lineHeight: 20,
  },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fill: { flex: 1 },
  actionsStacked: { justifyContent: 'flex-end' },
  action: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: fontSize.md,
    fontFamily: fontFamily.semibold, fontWeight: '600',
  },
});
