import { useContext, useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View as RNView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, IconButton, Text, TextInput, TextScaleContext, View, useColors } from '@/components/Themed';
import { useSheetTop } from '@/hooks/useSheetTop';
import { formatDateForApi, formatFullDayLabel, getWeekStart, parseDateFromApi } from '@/hooks/useMealPlan';
import { iconSize } from '@/lib/largeText';
import { spokenDays } from '@/lib/planGroceries';
import { radius, spacing } from '@/constants/Colors';
import type { MealPlanEntry, MealType } from '@/types/recipe';

export type PlannedMealUpdate = { date?: string; meal_type?: MealType; planned_servings?: number };

const addDays = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const MARGIN = 20, DAY_GAP = 4;

/** Move a planned meal to another day or meal, change its servings, or take it off the plan. */
export function PlannedMealSheet({ entry, meals, saving, onSave, onRemove, onClose }: {
  entry: MealPlanEntry | null;
  meals: readonly { type: MealType; label: string }[];
  saving: boolean;
  /** Only what changed. */
  onSave: (update: PlannedMealUpdate) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const colors = useColors(), insets = useSafeAreaInsets(), sheetTop = useSheetTop();
  const [date, setDate] = useState(''), [meal, setMeal] = useState<MealType>('dinner'), [servings, setServings] = useState(''), [weekOf, setWeekOf] = useState<Date | null>(null);
  const planned = String(entry?.planned_servings ?? entry?.servings ?? '');
  useEffect(() => {
    if (!entry) return;
    setDate(entry.date); setMeal(entry.meal_type); setServings(planned); setWeekOf(getWeekStart(parseDateFromApi(entry.date)));
  }, [entry]);
  const validServings = servings === planned || /^[1-9]\d{0,2}$/.test(servings);
  const update: PlannedMealUpdate = entry ? {
    ...(date !== entry.date && { date }),
    ...(meal !== entry.meal_type && { meal_type: meal }),
    ...(servings !== planned && validServings && { planned_servings: Number(servings) }),
  } : {};
  const step = (by: number) => setServings(String(Math.min(999, Math.max(1, (parseInt(servings, 10) || 0) + by))));
  const choice = (on: boolean) => [styles.choice, { backgroundColor: on ? colors.tint : colors.surface2 }];
  const ink = (on: boolean) => ({ color: on ? colors.onTint : colors.text });
  // Seven across when "Wed" fits a 44-point box, and equal boxes in fewer columns when it doesn't.
  const window = useWindowDimensions(), textScale = window.fontScale * useContext(TextScaleContext);
  const across = (count: number) => Math.floor((window.width - 2 * MARGIN - (count - 1) * DAY_GAP) / count);
  const dayWidth = across([7, 4, 3].find(count => across(count) >= Math.max(44, 30 * textScale + 8)) ?? 2);
  const week = weekOf ? Array.from({ length: 7 }, (_, index) => addDays(weekOf, index)) : [];
  // VoiceOver hears the month as a word, and the year once the weeks leave this one.
  const spoken = (day: Date) => spokenDays(formatFullDayLabel(day)) + (day.getFullYear() === new Date().getFullYear() ? '' : `, ${day.getFullYear()}`);
  const close = () => { if (!saving) onClose(); };
  const short = (day: Date) => `${MONTHS[day.getMonth()]} ${day.getDate()}`;
  return <Modal visible={!!entry} onRequestClose={close} allowSwipeDismissal={!saving} animationType="slide" presentationStyle="pageSheet">
    <View style={[styles.sheet, { paddingTop: sheetTop }]}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.lg }]}>
        <RNView>
          <Text accessibilityRole="header" style={styles.title}>Change meal</Text>
          <Text style={[styles.detail, { color: colors.textSecondary }]}>{entry?.recipe_title}</Text>
        </RNView>
        <RNView style={styles.section}>
          <RNView style={[styles.week, styles.top]}>
            <Text style={[styles.label, styles.weekLabel]}>{week.length ? `${short(week[0])} – ${short(week[6])}` : 'Day'}</Text>
            <IconButton icon="chevron-back" accessibilityLabel="Earlier week" disabled={saving} onPress={() => setWeekOf(current => current && addDays(current, -7))} />
            <IconButton icon="chevron-forward" accessibilityLabel="Later week" disabled={saving} onPress={() => setWeekOf(current => current && addDays(current, 7))} />
          </RNView>
          <RNView accessibilityRole="radiogroup" accessibilityLabel="Day" style={[styles.choices, styles.days]}>
            {week.map(day => {
              const value = formatDateForApi(day), on = value === date;
              return <TouchableOpacity key={value} accessibilityRole="radio" accessibilityLabel={spoken(day)} accessibilityState={{ checked: on }}
                disabled={saving} onPress={() => setDate(value)} style={[...choice(on), styles.day, { width: dayWidth }]}>
                <Text style={[styles.dayName, ink(on)]}>{WEEKDAYS[day.getDay()]}</Text>
                <Text style={[styles.dayNumber, ink(on)]}>{day.getDate()}</Text>
              </TouchableOpacity>;
            })}
          </RNView>
        </RNView>
        <RNView style={styles.section}>
          <Text style={styles.label}>Meal</Text>
          <RNView accessibilityRole="radiogroup" accessibilityLabel="Meal" style={styles.choices}>
            {meals.map(({ type, label }) => <TouchableOpacity key={type} accessibilityRole="radio" accessibilityState={{ checked: type === meal }}
              accessibilityLabel={label} disabled={saving} onPress={() => setMeal(type)} style={choice(type === meal)}>
              <Text style={[styles.choiceText, ink(type === meal)]}>{label}</Text>
            </TouchableOpacity>)}
          </RNView>
        </RNView>
        <RNView style={styles.section}>
          <Text style={styles.label}>Servings</Text>
          <RNView style={styles.week}>
            <IconButton icon="remove" size={iconSize(22, textScale)} accessibilityLabel="One serving fewer" disabled={saving} onPress={() => step(-1)} />
            <TextInput accessibilityLabel="Planned servings" keyboardType="number-pad" value={servings} onChangeText={setServings} maxLength={3} editable={!saving}
              style={[styles.servings, { color: colors.text, backgroundColor: colors.surface2 }]} />
            <IconButton icon="add" size={iconSize(22, textScale)} accessibilityLabel="One serving more" disabled={saving} onPress={() => step(1)} />
          </RNView>
        </RNView>
        <RNView style={styles.buttons}>
          <Button title="Save changes" disabled={saving || !validServings || Object.keys(update).length === 0} onPress={() => onSave(update)} />
          <Button title="Cancel" variant="secondary" disabled={saving} onPress={close} />
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Remove ${entry?.recipe_title ?? 'this meal'} from your plan`} onPress={onRemove} disabled={saving} style={styles.remove}>
            <Text style={[styles.choiceText, { color: colors.error }]}>Remove from plan</Text>
          </TouchableOpacity>
        </RNView>
      </ScrollView>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  content: { paddingHorizontal: MARGIN, paddingTop: 16, gap: 24 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '600' },
  detail: { fontSize: 15, lineHeight: 20, marginTop: 4 },
  section: { gap: 8 },
  label: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  week: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // The arrows stay put when a longer range takes a second line.
  top: { alignItems: 'flex-start' },
  weekLabel: { flex: 1, paddingTop: 11 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  choiceText: { fontSize: 16, lineHeight: 21, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  days: { gap: DAY_GAP },
  day: { minHeight: 56, paddingHorizontal: 2, paddingVertical: 8 },
  dayName: { fontSize: 13, lineHeight: 18 },
  dayNumber: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  // A fixed share of the row: “4 people” and “5” leave the + where it is.
  servings: { flex: 1, minWidth: 0, maxWidth: 160, minHeight: 44, borderRadius: radius.md, paddingHorizontal: 12, fontSize: 17, textAlign: 'center' },
  buttons: { gap: 12 },
  remove: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
