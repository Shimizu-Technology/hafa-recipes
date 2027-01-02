/** The cook timers that belong to other steps, or other recipes, kept in view wherever the cook is in cook mode. */

import React from 'react';
import { ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';

import { PINNED_TEXT_SCALE, Text, useColors } from '@/components/Themed';
import { formatTime } from '@/components/CookTimerAccessory';
import { fontWeight, layout, radius } from '@/constants/Colors';
import { cookTimerPlace, orderCookTimers, timeWords, type CookTimer } from '@/lib/cookModeTimers';

export function CookTimerStrip({ timers, recipeId, onOpen, onDismiss, back }: {
  timers: CookTimer[];
  recipeId: string | undefined;
  /** Go to the step a timer belongs to. */
  onOpen: (timer: CookTimer) => void;
  /** Put a finished timer away. */
  onDismiss: (timer: CookTimer) => void;
  /** The way back after going to another step or recipe from here. */
  back?: { label: string; onPress: () => void };
}) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  if (timers.length === 0 && !back) return null;
  const wide = { maxWidth: Math.min(200 * Math.max(1, fontScale), width * 0.5) };
  // A chip never runs past the screen: its place gives way first, so the time and the × stay in view.
  const chip = [styles.chip, { maxWidth: width - layout.margin * 2 }];
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.content}>
      {back && <TouchableOpacity onPress={back.onPress} accessibilityRole="button" accessibilityLabel={back.label}
        style={[chip, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
        <Ionicons name="arrow-back" size={18} color={colors.actionText} />
        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} numberOfLines={1} style={[styles.time, { color: colors.actionText }, wide]}>{back.label}</Text>
      </TouchableOpacity>}
      {/* What's still counting comes first. A finished one has already rung, so it waits behind and says which time it was. */}
      {orderCookTimers(timers).map(timer => {
        const done = timer.remaining === 0;
        const place = cookTimerPlace(timer, recipeId);
        const time = formatTime(timer.remaining), length = timeWords(timer.total);
        const ink = done ? colors.onTint : colors.text;
        return (
          <View key={`${timer.recipeId}:${timer.stepIndex}`}
            style={[chip, { backgroundColor: done ? colors.tint : colors.backgroundElevated, borderColor: done ? colors.tint : colors.border }, done && styles.doneChip]}>
            <TouchableOpacity onPress={() => onOpen(timer)} style={styles.open} accessibilityRole="button"
              accessibilityLabel={done ? `${place}, ${length} timer done` : `${place} timer, ${time} left${timer.isPaused ? ', paused' : ''}`}
              accessibilityHint={timer.recipeId === recipeId ? 'Goes to that step' : 'Goes to that recipe'}>
              {!done && <Ionicons name={timer.isPaused ? 'pause-circle' : 'timer-outline'} size={18} color={colors.actionText} />}
              {/* A long title gives way, so the time stays in view beside it; a step number never does. */}
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.place, { color: ink }, timer.recipeId !== recipeId && [styles.long, wide]]} numberOfLines={1}>{place}</Text>
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={[styles.time, { color: done ? ink : colors.actionText }]}>{done ? `${length} done` : time}</Text>
            </TouchableOpacity>
            {done && <TouchableOpacity onPress={() => onDismiss(timer)} style={styles.putAway} accessibilityRole="button" accessibilityLabel={`Put ${place}, ${length} timer away`}>
              <Ionicons name="close" size={18} color={colors.onTint} />
            </TouchableOpacity>}
          </View>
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
    minHeight: 44, paddingHorizontal: 16, borderRadius: radius.full, borderWidth: StyleSheet.hairlineWidth,
  },
  open: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  doneChip: { paddingRight: 0, gap: 0 },
  putAway: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  place: { fontSize: 15, lineHeight: 20 },
  long: { flexShrink: 1 },
  time: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: fontWeight.bold, fontVariant: ['tabular-nums'] },
});
