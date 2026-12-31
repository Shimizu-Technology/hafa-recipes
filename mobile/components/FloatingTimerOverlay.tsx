/**
 * Floating Timer Overlay
 *
 * Shows the running cook timer when the user leaves cook mode; tap to return. When
 * the last one finishes it says Done until it's tapped. It sits at the bottom of the
 * screen, clear of titles, except over a recipe's photo.
 */

import React from 'react';
import {
  StyleSheet,
  TouchableOpacity,
  View as RNView,
} from 'react-native';
import { useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import Animated, {
  useAnimatedStyle,
  withSpring,
  useSharedValue,
  withSequence,
  withRepeat,
  FadeIn,
} from 'react-native-reanimated';

import { PINNED_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { formatTime, timerAccessibilityLabel, useCookTimerSummary } from '@/components/CookTimerAccessory';
import { useCookTimerRunning } from '@/contexts/TimerContext';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import {
  DOCKED_TIMER_HEIGHT,
  OVERLAY_GAP,
  cookTimerPlacement,
  isTabRoute,
  overlayBottom,
  useRecipeWithoutPhoto,
  useScreenDockHeight,
  useTabScreenBottomInset,
} from '@/lib/bottomOverlay';

export function FloatingTimerOverlay() {
  const summary = useCookTimerSummary();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const inTabs = isTabRoute(segments);
  const tabInset = useTabScreenBottomInset();
  const dock = useScreenDockHeight(inTabs ? 'tab' : 'window');
  const running = useCookTimerRunning();
  const withoutPhoto = useRecipeWithoutPhoto();
  const placement = cookTimerPlacement({ running: running && summary !== null, segments, withoutPhoto });

  // The clock icon pulses when the timer is about to end. Only the icon: a fading pill lets the page show
  // through and its text can't be read.
  const pulseOpacity = useSharedValue(1);
  const isUrgent = summary?.isUrgent ?? false;
  const reduceMotion = useReduceMotion();

  // Pulse animation when urgent - MUST be before any returns
  React.useEffect(() => {
    if (isUrgent && !reduceMotion) {
      pulseOpacity.value = withRepeat(
        withSequence(
          withSpring(0.35, { damping: 15, stiffness: 150 }),
          withSpring(1, { damping: 15, stiffness: 150 })
        ),
        -1,
        true
      );
    } else {
      pulseOpacity.value = withSpring(1);
    }
  }, [isUrgent, pulseOpacity, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.value,
  }));

  // Note: We avoid using exiting animations here due to a race condition bug
  // with React Native's New Architecture (Fabric) on Android that causes crashes
  // when views with exit animations are removed during navigation transitions
  if (!summary || placement === 'hidden') {
    return null;
  }
  const { primaryTimer, isDone, otherTimersCount, otherDoneCount, title, press } = summary;

  const foreground = isUrgent ? colors.onError : colors.onTint;

  // Above the tab bar or the screen's own bottom bar. Over a recipe's photo it goes 8 pt under the 52 pt header.
  const position = placement === 'top'
    ? { top: insets.top + 60 }
    : { bottom: overlayBottom({ inTabs, tabInset, windowInset: insets.bottom, clearance: inTabs ? 72 : OVERLAY_GAP, dock }) };

  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      pointerEvents="box-none"
      style={[
        styles.container,
        position,
      ]}
    >
      <TouchableOpacity
        style={[
          styles.banner,
          {
            backgroundColor: isUrgent ? colors.error : colors.tint,
          },
        ]}
        onPress={press}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={timerAccessibilityLabel(summary)}
        accessibilityHint={isDone ? 'Puts this timer away' : 'Returns to cook mode'}
      >
        <Animated.View style={animatedStyle}>
          <Ionicons
            name={isDone ? 'checkmark-circle' : primaryTimer.isPaused ? 'pause-circle' : 'timer-outline'}
            size={18}
            color={foreground}
          />
        </Animated.View>

        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.timerText, { color: foreground }]}>
          {isDone ? 'Done' : formatTime(primaryTimer.remaining)}
        </Text>

        {primaryTimer.isPaused && (
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.statusText, { color: foreground }]} numberOfLines={1}>paused</Text>
        )}

        {otherTimersCount > 0 && (
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.statusText, { color: foreground }]} numberOfLines={1}>+{otherTimersCount}</Text>
        )}

        {otherDoneCount > 0 && (
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.statusText, { color: foreground }]} numberOfLines={1}>{isDone ? `+${otherDoneCount}` : `${otherDoneCount} done`}</Text>
        )}

        <RNView style={[styles.separator, { backgroundColor: foreground, opacity: 0.3 }]} />

        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.recipeTitle, { color: foreground }]} numberOfLines={1}>
          {title}
        </Text>

        <Ionicons
          name={isDone ? 'close' : 'chevron-forward'}
          size={16}
          color={foreground}
        />
      </TouchableOpacity>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 1000,
    alignItems: 'center',
    paddingHorizontal: spacing.md,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: DOCKED_TIMER_HEIGHT,
    maxWidth: '100%',
    // Its words fit the height lists leave for it, up to the largest text the pill grows to.
    paddingVertical: 4,
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
    gap: spacing.xs,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  timerText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
    fontVariant: ['tabular-nums'],
  },
  statusText: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  separator: {
    width: 1,
    height: 14,
    backgroundColor: 'rgba(255,255,255,0.3)',
    marginHorizontal: spacing.xs,
  },
  recipeTitle: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    // The pill sizes to its content, so `flex: 1` collapsed the title to zero width.
    flexShrink: 1,
    maxWidth: 150,
  },
});
