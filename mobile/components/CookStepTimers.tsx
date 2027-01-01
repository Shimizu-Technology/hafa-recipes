import { useContext } from 'react';
import { StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { formatTime } from '@/components/CookTimerAccessory';
import { PINNED_TEXT_SCALE, Text, TextScaleContext, useColors } from '@/components/Themed';
import { radius, spacing } from '@/constants/Colors';
import { timeWords, type CookTimer } from '@/lib/cookModeTimers';

export type StepTime = { seconds: number; display: string };

/**
 * The timers of the step on screen, right under it. Each time the step says has its own button and its own timer, so
 * "grill 45 minutes, baste, then 30 more" rings twice. Every row has the running timer's height from the start, so
 * starting or stopping one moves nothing below it (UI-07).
 */
export function CookStepTimers({ times, timers, note, onStart, onOther, onPause, onRestart, onStop }: {
  times: StepTime[];
  /** In the same order as the times; the one after them was set by hand. */
  timers: (CookTimer | undefined)[];
  /** A line under the step's only timer. */
  note?: string | null;
  onStart: (slot: number, seconds: number) => void;
  /** Any other length, for this slot. */
  onOther: (slot: number, seconds?: number) => void;
  onPause: (timer: CookTimer) => void;
  onRestart: (timer: CookTimer) => void;
  onStop: (timer: CookTimer) => void;
}) {
  const colors = useColors();
  const textScale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  // One row, or two once large text wraps the buttons under the time.
  const rowHeight = textScale < 1.15 ? 60 : 68 + 28 * textScale, several = times.length > 1;
  // The words on these rows stop growing here, so a button is never taller than the running timer that takes its place.
  const fits = { maxFontSizeMultiplier: 1.8 };
  const control = [styles.control, { backgroundColor: colors.surface2 }];

  const running = (timer: CookTimer, name?: string) => {
    const done = timer.remaining === 0;
    return <View style={[styles.card, { backgroundColor: colors.tint + '18' }]}>
      <View style={styles.time} accessible accessibilityRole="timer"
        accessibilityLabel={`${name ? `${name} timer` : 'Timer'}${done ? ' done' : `, ${formatTime(timer.remaining)} left${timer.isPaused ? ', paused' : ''}`}`}>
        <Ionicons name={done ? 'checkmark-circle' : timer.isPaused ? 'pause-circle' : 'time'} size={28} color={colors.actionText} />
        <Text style={[styles.clock, { color: colors.actionText }]}>{done ? several ? `${timeWords(timer.total)} done` : 'Timer done' : formatTime(timer.remaining)}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View style={{ height: '100%', width: `${((timer.total - timer.remaining) / timer.total) * 100}%`, backgroundColor: colors.actionText }} />
      </View>
      <View style={styles.controls}>
        {!done && <TouchableOpacity onPress={() => onPause(timer)} style={control} accessibilityRole="button" accessibilityLabel={timer.isPaused ? 'Resume timer' : 'Pause timer'}>
          <Ionicons name={timer.isPaused ? 'play' : 'pause'} size={22} color={colors.text} />
        </TouchableOpacity>}
        <TouchableOpacity onPress={() => onRestart(timer)} style={control} accessibilityRole="button" accessibilityLabel="Restart timer">
          <Ionicons name="refresh" size={22} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity onPress={() => onStop(timer)} style={control} accessibilityRole="button" accessibilityLabel={done ? 'Put timer away' : 'Stop timer'}>
          <Ionicons name={done ? 'close' : 'stop'} size={22} color={colors.text} />
        </TouchableOpacity>
      </View>
    </View>;
  };
  const other = (slot: number, title: string, seconds?: number) => <TouchableOpacity onPress={() => onOther(slot, seconds)} style={styles.other} accessibilityRole="button">
    <Ionicons name="add-circle-outline" size={22} color={colors.textSecondary} />
    <Text {...fits} style={[styles.otherText, { color: colors.textSecondary }]}>{title}</Text>
  </TouchableOpacity>;

  return <View style={styles.section}>
    {times.map(({ seconds, display }, slot) => <View key={slot} style={[styles.row, { minHeight: rowHeight }]}>
      {timers[slot] ? running(timers[slot], several ? timeWords(timers[slot].total) : undefined) : <View style={styles.start}>
        <TouchableOpacity onPress={() => onStart(slot, seconds)} style={[styles.button, { backgroundColor: colors.tint + '20' }]} accessibilityRole="button" accessibilityLabel={`Start ${display} timer`}>
          <Ionicons name="timer-outline" size={22} color={colors.text} />
          <Text {...fits} style={[styles.buttonText, { color: colors.actionText }]}>{`Start ${display} timer`}</Text>
        </TouchableOpacity>
        {!several && <TouchableOpacity onPress={() => onOther(slot, seconds)} style={control} accessibilityRole="button" accessibilityLabel="Change the time">
          <Ionicons name="pencil" size={18} color={colors.text} />
        </TouchableOpacity>}
      </View>}
    </View>)}
    {times.length !== 1 && <View style={[styles.row, { minHeight: timers[times.length] || several ? rowHeight : 44 }]}>
      {timers[times.length] ? running(timers[times.length]!) : other(times.length, several ? 'Another time' : 'Add timer')}
    </View>}
    {note !== undefined && <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.note, { color: colors.textSecondary }, textScale >= 1.3 && { minHeight: 40 * Math.min(textScale, PINNED_TEXT_SCALE) }]} accessibilityLiveRegion="polite">{note ?? ' '}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  section: { paddingTop: spacing.md, marginBottom: spacing.md, gap: 4 },
  row: { justifyContent: 'center' },
  start: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  button: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 16, borderRadius: radius.lg },
  buttonText: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  card: { alignSelf: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderRadius: radius.lg, paddingVertical: 8, paddingHorizontal: 12, overflow: 'hidden' },
  time: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  clock: { flexShrink: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', fontVariant: ['tabular-nums'] },
  track: { position: 'absolute', left: 12, right: 12, bottom: 2, height: 2, borderRadius: 2, overflow: 'hidden' },
  controls: { flexDirection: 'row', gap: 4 },
  control: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  // Lined up with the step's words: the icon starts where they do.
  other: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  otherText: { flexShrink: 1, fontSize: 17, lineHeight: 22 },
  note: { fontSize: 15, lineHeight: 20 },
});
