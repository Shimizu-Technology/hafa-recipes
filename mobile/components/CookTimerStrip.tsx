/** The cook timers that belong to other steps, or other recipes, kept in view wherever the cook is in cook mode. */

import React from 'react';
import { ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';
import Ionicons from '@/components/Icon';

import { PINNED_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { formatTime } from '@/components/CookTimerAccessory';
import { fontWeight, layout, radius } from '@/constants/Colors';
import { cookTimerPlace, type CookTimer } from '@/lib/cookModeTimers';

export function CookTimerStrip({ timers, recipeId, onOpen, onDismiss }: {
  timers: CookTimer[];
  recipeId: string | undefined;
  /** Go to the step a running or paused timer belongs to. */
  onOpen: (timer: CookTimer) => void;
  /** Put a finished timer away. */
  onDismiss: (timer: CookTimer) => void;
}) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  if (timers.length === 0) return null;
  // Finished first, then whichever ends soonest.
  const ordered = [...timers].sort((a, b) => a.remaining - b.remaining);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.content}>
      {ordered.map(timer => {
        const done = timer.remaining === 0;
        const place = cookTimerPlace(timer, recipeId);
        const time = formatTime(timer.remaining);
        return (
          <TouchableOpacity
            key={`${timer.recipeId}:${timer.stepIndex}`}
            onPress={() => (done ? onDismiss(timer) : onOpen(timer))}
            style={[styles.chip, { backgroundColor: done ? colors.tint : colors.backgroundElevated, borderColor: done ? colors.tint : colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={done ? `${place} timer done` : `${place} timer, ${time} left${timer.isPaused ? ', paused' : ''}`}
            accessibilityHint={done ? 'Puts this timer away' : timer.recipeId === recipeId ? 'Goes to that step' : 'Goes to that recipe'}
          >
            {!done && <Ionicons name={timer.isPaused ? 'pause-circle' : 'timer-outline'} size={18} color={colors.actionText} />}
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.place, { color: done ? colors.onTint : colors.text },
              // A long title gives way, so the time stays in view beside it; a step number never does.
              timer.recipeId !== recipeId && { maxWidth: Math.min(200 * Math.max(1, fontScale), width * 0.55) }]} numberOfLines={1}>{place}</Text>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.time, { color: done ? colors.onTint : colors.actionText }]}>{done ? 'Done' : time}</Text>
            {done && <Ionicons name="close" size={16} color={colors.onTint} />}
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  strip: { flexGrow: 0 },
  content: { paddingHorizontal: layout.margin, paddingVertical: 8, gap: 8 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    minHeight: 44, paddingHorizontal: 16, paddingVertical: 8, borderRadius: radius.full, borderWidth: StyleSheet.hairlineWidth,
  },
  place: { fontSize: 15, lineHeight: 20 },
  time: { fontSize: 15, lineHeight: 20, fontWeight: fontWeight.bold, fontVariant: ['tabular-nums'] },
});
