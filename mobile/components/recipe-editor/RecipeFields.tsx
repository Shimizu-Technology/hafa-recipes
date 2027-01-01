import { useContext, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, Image, StyleSheet, TouchableOpacity, useWindowDimensions, View, type TextInput as NativeTextInput, type TextInputProps } from 'react-native';
import Ionicons from '@/components/Icon';
import { NutritionPanel } from '@/components/NutritionPanel';
import { Text, TextInput, TextScaleContext, useColors } from '@/components/Themed';
import { fontSize, fontWeight, radius, spacing } from '@/constants/Colors';
import { editorStyles } from './styles';

/** Everything around the lists in Write your own and Edit recipe, so both read and fit the same. */
function useField() {
  const colors = useColors();
  return { colors, box: [editorStyles.input, { color: colors.text, backgroundColor: colors.backgroundSecondary, borderColor: colors.border }] };
}

export function PhotoField({ uri, onPress }: { uri: string | null; onPress: () => void }) {
  const { colors } = useField();
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={uri ? 'Change recipe photo' : 'Add recipe photo'} onPress={onPress} activeOpacity={0.7}
    style={[styles.photo, { backgroundColor: colors.backgroundSecondary }]}>
    {uri ? <>
      <Image source={{ uri }} style={styles.image} />
      <View style={styles.overlay}>
        <Ionicons name="camera" size={20} color="#FFFFFF" />
        <Text maxFontSizeMultiplier={2} style={styles.overlayText}>Change photo</Text>
      </View>
    </> : <View style={styles.noPhoto}>
      <Ionicons name="camera-outline" size={40} color={colors.textMuted} />
      <Text style={[styles.noPhotoText, { color: colors.textSecondary }]}>Add photo</Text>
    </View>}
  </TouchableOpacity>;
}

export function TitleField({ value, onChange, inputRef }: { value: string; onChange: (value: string) => void; inputRef?: Ref<NativeTextInput> }) {
  const { colors, box } = useField();
  return <View style={editorStyles.section}>
    <Text style={[editorStyles.label, { color: colors.text }]}>Title *</Text>
    <TextInput style={box} value={value} onChangeText={text => onChange(text.replace(/\s*\n\s*/g, ' '))} multiline submitBehavior="blurAndSubmit" ref={inputRef}
      placeholder="Recipe name" placeholderTextColor={colors.textMuted} accessibilityLabel="Recipe title" />
  </View>;
}

export type Basics = { servings: string; prepTime: string; cookTime: string; totalTime: string };
const BASICS: { key: keyof Basics; label: string; placeholder: string; keyboardType?: TextInputProps['keyboardType'] }[][] = [
  [{ key: 'servings', label: 'Servings', placeholder: 'e.g. 4', keyboardType: 'number-pad' }, { key: 'prepTime', label: 'Prep time', placeholder: 'e.g. 15 min' }],
  [{ key: 'cookTime', label: 'Cook time', placeholder: 'e.g. 30 min' }, { key: 'totalTime', label: 'Total time', placeholder: 'e.g. 45 min' }],
];

/** Two to a row, or one where the words are large. */
export function BasicsFields({ values, onChange }: { values: Basics; onChange: (key: keyof Basics, value: string) => void }) {
  const { colors, box } = useField();
  const stack = useWindowDimensions().fontScale * useContext(TextScaleContext) >= 1.3;
  return <View style={[editorStyles.section, styles.basics]}>
    {BASICS.map((row, index) => <View key={index} style={[editorStyles.row, stack && editorStyles.stacked]}>
      {row.map(({ key, label, placeholder, keyboardType }) => <View key={key} style={!stack && editorStyles.half}>
        <Text style={[editorStyles.label, { color: colors.text }]}>{label}</Text>
        <TextInput style={box} value={values[key]} onChangeText={value => onChange(key, value)} keyboardType={keyboardType}
          placeholder={placeholder} placeholderTextColor={colors.textMuted} accessibilityLabel={label} />
      </View>)}
    </View>)}
  </View>;
}

export function NotesField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { colors, box } = useField();
  return <View style={editorStyles.section}>
    <Text accessibilityRole="header" style={[editorStyles.sectionTitle, editorStyles.sectionTitleAlone]}>Notes</Text>
    <TextInput style={[box, editorStyles.tall]} value={value} onChangeText={onChange} multiline
      placeholder="Tips, swaps or variations" placeholderTextColor={colors.textMuted} accessibilityLabel="Recipe notes" />
  </View>;
}

export function TagsField({ value, onChange, ...pill }: { value: string; onChange: (value: string) => void; busy: boolean; disabled: boolean; onSuggest: () => void }) {
  const { colors, box } = useField();
  return <View style={editorStyles.section}>
    <SectionRow title="Tags"><AiPill label="Suggest" accessibilityLabel="Suggest tags" busy={pill.busy} disabled={pill.disabled} onPress={pill.onSuggest} /></SectionRow>
    <TextInput style={box} value={value} onChangeText={onChange} multiline submitBehavior="blurAndSubmit"
      placeholder="e.g. dinner, quick, easy" placeholderTextColor={colors.textMuted} accessibilityLabel="Tags, separated by commas" />
  </View>;
}

export function NutritionField({ panel, isStale, busy, disabled, onEstimate }: {
  /** What's known, or nothing yet. */
  panel: Pick<Parameters<typeof NutritionPanel>[0], 'nutrition' | 'metadata'> | null;
  isStale?: boolean;
  busy: boolean;
  disabled: boolean;
  onEstimate: () => void;
}) {
  const { colors } = useField();
  return <View style={editorStyles.section}>
    <SectionRow title="Nutrition"><AiPill label="Estimate" accessibilityLabel="Estimate nutrition" busy={busy} disabled={disabled} onPress={onEstimate} /></SectionRow>
    {isStale && <View style={[styles.stale, { backgroundColor: colors.warning + '14', borderColor: colors.warning }]}>
      <Ionicons name="alert-circle-outline" size={20} color={colors.warning} />
      <Text style={[styles.staleText, { color: colors.textSecondary }]}>Ingredients or servings changed. Estimate again to refresh this, or save it clearly marked as out of date.</Text>
    </View>}
    {panel ? <NutritionPanel {...panel} titleAbove staleAbove={isStale} isLoading={busy} />
      : <Text style={[styles.hint, { color: colors.textSecondary }]}>Estimate nutrition from your ingredients. Without a serving count, estimates cover the whole recipe.</Text>}
  </View>;
}

function SectionRow({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.titleRow}><Text accessibilityRole="header" style={editorStyles.sectionTitle}>{title}</Text>{children}</View>;
}

/** A small AI action, outlined: Save is the page's one filled button. The label stays laid out under the spinner, so the pill keeps its size while it works (UI-07). */
function AiPill({ label, accessibilityLabel, busy, disabled, onPress }: { label: string; accessibilityLabel: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  const { colors } = useField();
  return <TouchableOpacity onPress={onPress} disabled={busy || disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled: busy || disabled, busy }} style={[styles.pill, { borderColor: colors.border, backgroundColor: disabled && !busy ? 'transparent' : colors.backgroundSecondary }]}>
    <View style={[styles.pillContent, busy && styles.hidden]}>
      <Ionicons name="sparkles" size={14} color={disabled ? colors.textMuted : colors.actionText} />
      <Text style={[styles.pillText, { color: disabled && !busy ? colors.textMuted : colors.text }]}>{label}</Text>
    </View>
    {busy && <ActivityIndicator style={styles.spinner} size="small" color={colors.actionText} />}
  </TouchableOpacity>;
}

/** The form's own last button. Its label stays laid out under the spinner too. */
export function SaveButton({ title, busy, disabled, onPress }: { title: string; busy: boolean; disabled?: boolean; onPress: () => void }) {
  const { colors } = useField(), off = busy || !!disabled;
  return <TouchableOpacity onPress={onPress} disabled={off} style={[styles.save, { backgroundColor: colors.tint }]} accessibilityRole="button"
    accessibilityLabel={busy ? 'Saving recipe' : undefined} accessibilityState={{ disabled: off, busy }}>
    <Text style={[styles.saveText, { color: colors.onTint }, busy && styles.hidden]}>{title}</Text>
    {busy && <ActivityIndicator style={styles.spinner} size="small" color={colors.onTint} />}
  </TouchableOpacity>;
}

const styles = StyleSheet.create({
  photo: { minHeight: 180, borderRadius: radius.lg, marginBottom: spacing.lg, overflow: 'hidden' },
  image: { width: '100%', height: 200 },
  overlay: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm, backgroundColor: 'rgba(0,0,0,0.5)' },
  overlayText: { color: '#FFFFFF', fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  noPhoto: { flex: 1, minHeight: 180, alignItems: 'center', justifyContent: 'center', gap: spacing.xs, padding: spacing.md },
  noPhotoText: { fontSize: fontSize.md },
  basics: { gap: spacing.md },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  stale: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm },
  staleText: { flex: 1, fontSize: 15, lineHeight: 20 },
  hint: { fontSize: 15, lineHeight: 20 },
  pill: { minWidth: 44, minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderWidth: 1, borderRadius: radius.full },
  pillContent: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  pillText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: fontWeight.medium },
  hidden: { opacity: 0 },
  spinner: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  save: { minHeight: 50, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  saveText: { fontSize: fontSize.md, fontWeight: fontWeight.semibold, textAlign: 'center' },
});
