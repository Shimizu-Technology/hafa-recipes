import { useContext, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, PINNED_TEXT_SCALE, Text, TextInput, TextScaleContext, useColors } from '@/components/Themed';
import { radius, spacing } from '@/constants/Colors';

const PRESETS = [1, 5, 10, 15, 20, 30, 45, 60];
/** The times and boxes stop growing here, so two times still fit side by side and the boxes stay in one row. */
const PRESET_SCALE = 2;
const split = (seconds: number | undefined) => seconds
  ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((part) => part ? String(part) : '') : ['', '', ''];

/** Any length of timer: one tap for the usual ones, or hours, minutes and seconds. Starts on the time the step says, if it says one. */
export function CookTimerDialog({ visible, seconds, onStart, onClose }: {
  visible: boolean;
  /** The time the step says, to change. */
  seconds?: number;
  onStart: (seconds: number) => void;
  onClose: () => void;
}) {
  const colors = useColors(), insets = useSafeAreaInsets();
  const textScale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  const [parts, setParts] = useState(split(seconds));
  useEffect(() => { if (visible) setParts(split(seconds)); }, [visible, seconds]);
  const total = parts.reduce((sum, part, index) => sum + (parseInt(part, 10) || 0) * [3600, 60, 1][index], 0);
  return <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {/* Beside the card, not around it, so the card scrolls from anywhere and VoiceOver reaches what's in it. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
      <View accessibilityViewIsModal style={[styles.card, { backgroundColor: colors.backgroundSecondary, marginTop: insets.top + spacing.sm, marginBottom: insets.bottom + spacing.sm }]}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" bounces={false}>
          <Text accessibilityRole="header" style={styles.title}>{seconds ? 'Change the time' : 'Set a timer'}</Text>
          <View style={styles.presets}>
            {PRESETS.map((minutes) => <TouchableOpacity key={minutes} onPress={() => onStart(minutes * 60)} accessibilityRole="button"
              accessibilityLabel={minutes === 60 ? 'Start 1 hour timer' : `Start ${minutes} minute timer`}
              style={[styles.preset, { minWidth: 66 * Math.min(textScale, PRESET_SCALE) }, { backgroundColor: colors.surface2 }]}>
              <Text maxFontSizeMultiplier={PRESET_SCALE} style={[styles.presetText, { color: colors.text }]}>{minutes === 60 ? '1 hour' : `${minutes} min`}</Text>
            </TouchableOpacity>)}
          </View>
          <View style={styles.fields}>
            {['Hours', 'Minutes', 'Seconds'].map((label, index) => <View key={label} style={styles.field}>
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} numberOfLines={1} adjustsFontSizeToFit style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
              <TextInput maxFontSizeMultiplier={PRESET_SCALE} accessibilityLabel={`Timer ${label.toLowerCase()}`} value={parts[index]} keyboardType="number-pad" maxLength={2}
                placeholder="0" placeholderTextColor={colors.textMuted} onChangeText={(text) => setParts((current) => current.map((part, at) => at === index ? text.replace(/\D/g, '') : part))}
                style={[styles.input, { color: colors.text, backgroundColor: colors.surface2 }]} />
            </View>)}
          </View>
          <Button title="Start timer" disabled={total === 0} onPress={() => onStart(total)} />
          <TouchableOpacity onPress={onClose} accessibilityRole="button" style={styles.cancel}>
            <Text style={[styles.cancelText, { color: colors.actionText }]}>Cancel</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.6)', justifyContent: 'center', paddingHorizontal: 20 },
  card: { borderRadius: radius.lg, flexShrink: 1, maxWidth: 480, width: '100%', alignSelf: 'center', overflow: 'hidden' },
  content: { padding: 20, gap: 16 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '600' },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // Four to a row, fewer once the words need it.
  preset: { flexGrow: 1, flexBasis: '21%', minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 10, borderRadius: radius.md },
  presetText: { fontSize: 16, lineHeight: 21, fontWeight: '600', textAlign: 'center' },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  field: { flexGrow: 1, flexBasis: 80, minWidth: 80, gap: 4 },
  label: { fontSize: 15, lineHeight: 20 },
  input: { minHeight: 48, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 8, fontSize: 20, textAlign: 'center' },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  cancelText: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
});
