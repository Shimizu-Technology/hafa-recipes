import { useContext, useRef } from 'react';
import { StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { formatTime } from '@/components/CookTimerAccessory';
import { PINNED_TEXT_SCALE, Text, TextScaleContext, useColors } from '@/components/Themed';
import { layout, radius, spacing } from '@/constants/Colors';
import { timeWords, type CookTimer } from '@/lib/cookModeTimers';

export type StepTime = { seconds: number; display: string };
const CLOCK_LINE = 28, CLOCK_TEXT_SCALE = 2.5;

/**
 * The timers of the step on screen, right under it. Each time the step says has its own button and its own timer, so
 * "grill 45 minutes, baste, then 30 more" rings twice. Every row has the running timer's height and room for its status
 * from the start, so starting or stopping one moves nothing below it (UI-07). Only the last row, for any other time,
 * waits in large text until it has held a timer: there the room would be half a screen of nothing.
 */
export function CookStepTimers({ times, timers, hint, statusOf, onStart, onOther, onPause, onRestart, onStop }: {
  times: StepTime[];
  /** In the same order as the times; the one after them was set by hand. */
  timers: (CookTimer | undefined)[];
  /** A line under the step's only time while its timer isn't counting. */
  hint?: string;
  /** What a timer's clock and alert are doing. */
  statusOf: (timer: CookTimer) => string;
  onStart: (slot: number, seconds: number) => void;
  /** Any other length, for this slot. */
  onOther: (slot: number, seconds?: number) => void;
  onPause: (timer: CookTimer) => void;
  onRestart: (timer: CookTimer) => void;
  onStop: (timer: CookTimer) => void;
}) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  const textScale = fontScale * useContext(TextScaleContext), several = times.length > 1;
  // Large text puts the buttons under the time. The clock shrinks to stay on one line, so either way the height is known.
  const isStacked = textScale >= 1.15;
  const rowHeight = isStacked ? 68 + Math.max(44, CLOCK_LINE * Math.min(textScale, CLOCK_TEXT_SCALE)) : 60;
  const hadOther = useRef(false);
  if (timers[times.length]) hadOther.current = true;
  const keepsOther = !isStacked || hadOther.current;
  // The longest status is about 310 points wide, and takes a second line where that doesn't fit.
  const noteScale = Math.min(textScale, PINNED_TEXT_SCALE), noteHeight = 20 * noteScale * (310 * noteScale > width - layout.margin * 2 ? 2 : 1);
  // The words on these rows stop growing here, so a button is never taller than the running timer that takes its place.
  const fits = { maxFontSizeMultiplier: 1.8 };
  const control = [styles.control, { backgroundColor: colors.surface2 }];

  /** With several on screen each one is called by its length, as in "Pause 45 min timer". */
  const running = (timer: CookTimer, slot: number) => {
    const done = timer.remaining === 0, name = several ? times[slot]?.seconds === timer.total ? times[slot].display : timeWords(timer.total) : undefined;
    const called = name ? `${name} timer` : 'timer';
    return <View style={[styles.card, isStacked && styles.stacked, { backgroundColor: colors.tint + '18' }]}>
      <View style={styles.time} accessible accessibilityRole="timer"
        accessibilityLabel={`${name ? `${name} timer` : 'Timer'}${done ? ' done' : `, ${formatTime(timer.remaining)} left${timer.isPaused ? ', paused' : ''}`}`}>
        <Ionicons name={done ? 'checkmark-circle' : timer.isPaused ? 'pause-circle' : 'time'} size={28} color={colors.actionText} />
        <Text maxFontSizeMultiplier={CLOCK_TEXT_SCALE} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.3} style={[styles.clock, { color: colors.actionText }]}>{done ? name ? `${name} done` : 'Timer done' : formatTime(timer.remaining)}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View style={{ height: '100%', width: `${Math.min(100, Math.max(0, (1 - timer.remaining / timer.total) * 100))}%`, backgroundColor: colors.actionText }} />
      </View>
      <View style={styles.controls}>
        {!done && <TouchableOpacity onPress={() => onPause(timer)} style={control} accessibilityRole="button" accessibilityLabel={`${timer.isPaused ? 'Resume' : 'Pause'} ${called}`}>
          <Ionicons name={timer.isPaused ? 'play' : 'pause'} size={22} color={colors.text} />
        </TouchableOpacity>}
        <TouchableOpacity onPress={() => onRestart(timer)} style={control} accessibilityRole="button" accessibilityLabel={`Restart ${called}`}>
          <Ionicons name="refresh" size={22} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity onPress={() => onStop(timer)} style={control} accessibilityRole="button" accessibilityLabel={done ? `Put ${called} away` : `Stop ${called}`}>
          <Ionicons name={done ? 'close' : 'stop'} size={22} color={colors.text} />
        </TouchableOpacity>
      </View>
    </View>;
  };
  const other = (slot: number, title: string, seconds?: number) => <TouchableOpacity onPress={() => onOther(slot, seconds)} style={styles.other} accessibilityRole="button">
    <Ionicons name="add-circle-outline" size={22} color={colors.textSecondary} />
    <Text {...fits} style={[styles.otherText, { color: colors.textSecondary }]}>{title}</Text>
  </TouchableOpacity>;

  const status = (timer: CookTimer | undefined) => {
    const words = timer && timer.remaining > 0 ? statusOf(timer) : several ? undefined : hint;
    return <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.note, { color: colors.textSecondary }, { minHeight: noteHeight }]}
      accessibilityLiveRegion="polite" accessibilityElementsHidden={!words} importantForAccessibility={words ? 'auto' : 'no-hide-descendants'}>{words ?? ' '}</Text>;
  };

  return <View style={styles.section}>
    {times.map(({ seconds, display }, slot) => <View key={slot}><View style={[styles.row, { minHeight: rowHeight }]}>
      {timers[slot] ? running(timers[slot], slot) : <View style={styles.start}>
        <TouchableOpacity onPress={() => onStart(slot, seconds)} style={[styles.button, { backgroundColor: colors.tint + '20' }]} accessibilityRole="button" accessibilityLabel={`Start ${display} timer`}>
          <Ionicons name="timer-outline" size={22} color={colors.text} />
          <Text {...fits} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.4} style={[styles.buttonText, { color: colors.actionText }]}>{`Start ${display} timer`}</Text>
        </TouchableOpacity>
        {!several && <TouchableOpacity onPress={() => onOther(slot, seconds)} style={control} accessibilityRole="button" accessibilityLabel="Change the time">
          <Ionicons name="pencil" size={18} color={colors.text} />
        </TouchableOpacity>}
      </View>}
    </View>{status(timers[slot])}</View>)}
    {times.length !== 1 && <View><View style={[styles.row, keepsOther && { minHeight: rowHeight }]}>
      {timers[times.length] ? running(timers[times.length]!, times.length) : other(times.length, several ? 'Another time' : 'Add timer')}
    </View>{keepsOther && status(timers[times.length])}</View>}
  </View>;
}

const styles = StyleSheet.create({
  section: { paddingTop: spacing.md, marginBottom: spacing.md, gap: spacing.sm },
  row: { justifyContent: 'center' },
  start: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  button: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 16, borderRadius: radius.lg },
  buttonText: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  card: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.lg, paddingVertical: 8, paddingHorizontal: 12, overflow: 'hidden' },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  time: { flexShrink: 1, maxWidth: '100%', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  clock: { flexShrink: 1, fontSize: 22, lineHeight: CLOCK_LINE, fontWeight: '700', fontVariant: ['tabular-nums'] },
  track: { position: 'absolute', left: 12, right: 12, bottom: 2, height: 2, borderRadius: 2, overflow: 'hidden' },
  controls: { flexDirection: 'row', gap: 4 },
  control: { width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  // Lined up with the step's words: the icon starts where they do.
  other: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  otherText: { flexShrink: 1, fontSize: 17, lineHeight: 22 },
  note: { fontSize: 15, lineHeight: 20 },
});
