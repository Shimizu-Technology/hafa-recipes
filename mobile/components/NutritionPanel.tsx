import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, useColors } from '@/components/Themed';
import { fontFamily, fontSize, radius, spacing } from '@/constants/Colors';
import type { DerivedValueMetadata, Nutrition } from '@/types/recipe';
import {
  nutritionAssumptions, nutritionBases, nutritionProvenance, nutritionStatusMessage,
  selectNutritionBasis, type NutritionBasisId,
  nutrientNumber,
} from '@/lib/nutritionPresentation';

export function NutritionPanel({ nutrition, metadata, scaleFactor = 1, isLoading = false, error,
  onRefresh, selectedBasisId, onBasisChange, recipeServings, macrosAbove = false, titleAbove = false, staleAbove = false }: {
  nutrition?: Nutrition | null; metadata?: Partial<DerivedValueMetadata>; scaleFactor?: number;
  isLoading?: boolean; error?: string | null; onRefresh?: () => void;
  selectedBasisId?: NutritionBasisId; onBasisChange?: (basisId: NutritionBasisId) => void;
  recipeServings?: number | null;
  /** Calories and macros are already shown right above, for the same basis. */
  macrosAbove?: boolean;
  /** "Nutrition" is already the heading right above. */
  titleAbove?: boolean;
  /** That it's out of date is already said right above. */
  staleAbove?: boolean;
}) {
  const colors = useColors();
  const oneAcross = useWindowDimensions().fontScale >= 2;
  const scaleFontSize = (size: number) => size; // Shared Text applies the app preference.
  const [localBasisId, setLocalBasisId] = useState<NutritionBasisId>();
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const bases = nutritionBases(nutrition, scaleFactor, recipeServings);
  // A controlled parent can reset to undefined after a recipe revision.
  // Never let an earlier local choice override that default selection.
  const requestedBasisId = onBasisChange ? selectedBasisId : selectedBasisId ?? localBasisId;
  const basis = selectNutritionBasis(bases, requestedBasisId);
  const assumptions = nutritionAssumptions(nutrition, metadata);
  const statusMessage = nutritionStatusMessage(Boolean(basis), metadata);
  const provenance = nutritionProvenance(metadata);
  // Keep large text readable with the product's existing dark/light action colors.
  const actionColor = colors.actionText;
  const textStyles = {
    title: { fontSize: scaleFontSize(fontSize.lg), lineHeight: scaleFontSize(24) },
    body: { fontSize: scaleFontSize(fontSize.sm), lineHeight: scaleFontSize(20) },
    value: { fontSize: scaleFontSize(fontSize.xl), lineHeight: scaleFontSize(28) },
  };
  const assumptionsKey = JSON.stringify(assumptions);
  useEffect(() => { setDetailsExpanded(false); }, [assumptionsKey]);

  const hidesTitle = titleAbove && !!basis;
  return <View style={styles.container}>
    {(!hidesTitle || onRefresh) && <View style={[styles.header, hidesTitle && styles.headerEnd]}>
      {!hidesTitle && <Text accessibilityRole={titleAbove ? undefined : 'header'} style={[styles.title, textStyles.title, { color: colors.text }]}>
        {isLoading ? 'Updating nutrition…' : basis ? 'Nutrition' : 'Nutrition unavailable'}
      </Text>}
      {onRefresh && <TouchableOpacity onPress={onRefresh} disabled={isLoading} style={styles.action}
        accessibilityRole="button" accessibilityLabel={basis ? 'Refresh nutrition' : 'Estimate nutrition'}
        accessibilityState={{ disabled: isLoading, busy: isLoading }}>
        {isLoading ? <ActivityIndicator color={actionColor} /> : <Text style={[textStyles.body, { color: actionColor, fontFamily: fontFamily.semibold, fontWeight: '600' }]}>
          {basis ? 'Refresh' : 'Estimate'}</Text>}
      </TouchableOpacity>}
    </View>}
    {statusMessage && !(staleAbove && metadata?.status === 'stale') && <View style={[styles.notice, { backgroundColor: colors.backgroundSecondary,
      borderColor: metadata?.status === 'stale' ? colors.warning : colors.border }]}>
      <Text style={[textStyles.body, { color: metadata?.status === 'stale' ? colors.warning : colors.textSecondary }]}>{statusMessage}</Text>
    </View>}
    {error && <Text accessibilityRole="alert" style={[textStyles.body, { color: colors.error }]}>{error}</Text>}
    {basis && <>
      {bases.length > 1 ? <View accessibilityRole="tablist" style={styles.bases}>
        {bases.map((option) => <TouchableOpacity key={option.id} style={[styles.basisButton,
          { borderColor: option.id === basis.id ? actionColor : colors.border,
            backgroundColor: option.id === basis.id ? colors.backgroundSecondary : 'transparent' }]}
          onPress={() => {
            if (onBasisChange) onBasisChange(option.id);
            else setLocalBasisId(option.id);
          }}
          accessibilityRole="tab" accessibilityLabel={option.label} accessibilityState={{ selected: option.id === basis.id }}>
          <Text style={[textStyles.body, { color: option.id === basis.id ? actionColor : colors.textSecondary,
            fontFamily: option.id === basis.id ? fontFamily.semibold : fontFamily.regular }]}>{option.label}</Text>
        </TouchableOpacity>)}
      </View> : <Text style={[textStyles.body, { color: colors.text, fontFamily: fontFamily.semibold, fontWeight: '600' }]}>{basis.label}</Text>}
      {basis.detail && <Text style={[textStyles.body, { color: colors.textSecondary }]}>{basis.detail}</Text>}
      {!macrosAbove && <View style={styles.primaryGrid}>
        {basis.values.filter((item) => ['calories', 'protein', 'carbs', 'fat'].includes(item.key)).map((item) =>
          <View key={item.key} style={[styles.primaryCell, oneAcross && { flexBasis: '100%' }, { backgroundColor: colors.backgroundSecondary }]}
            accessible accessibilityLabel={`${item.label}: ${nutrientNumber(item.value)} ${item.unit}`}>
            <Text style={[styles.value, textStyles.value, { color: colors.text }]}>{nutrientNumber(item.value)} <Text style={textStyles.body}>{item.unit}</Text></Text>
            <Text style={[textStyles.body, { color: colors.textSecondary }]}>{item.label}</Text>
          </View>)}
      </View>}
      {basis.values.filter((item) => ['fiber', 'sugar', 'sodium'].includes(item.key)).map((item) =>
        <View key={item.key} style={[styles.nutrientRow, { borderBottomColor: colors.border }]}
          accessible accessibilityLabel={`${item.label}: ${nutrientNumber(item.value)} ${item.unit}`}>
          <Text style={[textStyles.body, { color: colors.textSecondary }]}>{item.label}</Text>
          <Text style={[textStyles.body, { color: colors.text, fontFamily: fontFamily.semibold, fontWeight: '600' }]}>{nutrientNumber(item.value)} {item.unit}</Text>
        </View>)}
    </>}
    {basis && <Text style={[textStyles.body, { color: colors.textSecondary }]}>{provenance}</Text>}
    {assumptions.length > 0 && <View style={[styles.details, { borderTopColor: colors.border }]}>
      <TouchableOpacity onPress={() => setDetailsExpanded(!detailsExpanded)} style={styles.detailsToggle}
        accessibilityRole="button" accessibilityLabel={`Calculation details. ${assumptions.length} ${assumptions.length === 1 ? 'assumption' : 'assumptions'}`}
        accessibilityState={{ expanded: detailsExpanded }}>
        <Text style={[textStyles.body, styles.detailsTitle, { color: actionColor }]}>Calculation details</Text>
        <Text style={[textStyles.body, { color: colors.textMuted }]}>{assumptions.length}</Text>
        <Ionicons name={detailsExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={actionColor} />
      </TouchableOpacity>
      {detailsExpanded && <View style={styles.assumptions}>
        {assumptions.map((assumption, index) => <View key={assumption} style={styles.assumptionRow}>
          <Text style={[textStyles.body, { color: colors.textMuted }]}>{index + 1}.</Text>
          <Text style={[textStyles.body, styles.assumptionText, { color: colors.textSecondary }]}>{assumption}</Text>
        </View>)}
      </View>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  container: { gap: spacing.sm, marginBottom: spacing.lg },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, justifyContent: 'space-between' },
  headerEnd: { justifyContent: 'flex-end' },
  title: { fontFamily: fontFamily.semibold, fontWeight: '600', flexGrow: 1, flexShrink: 1 },
  action: { minHeight: 44, minWidth: 44, paddingHorizontal: spacing.sm, justifyContent: 'center', alignItems: 'center' },
  notice: { borderWidth: 1, borderRadius: radius.md, padding: spacing.sm },
  bases: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  basisButton: { minHeight: 44, minWidth: 44, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm, alignItems: 'center', justifyContent: 'center', flexShrink: 1 },
  primaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  primaryCell: { padding: spacing.md, borderRadius: radius.md, minWidth: '45%', flexGrow: 1, flexBasis: '45%' },
  value: { fontFamily: fontFamily.semibold, fontWeight: '600' },
  nutrientRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm,
    minHeight: 36, paddingVertical: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  details: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: spacing.sm },
  detailsToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48, paddingVertical: spacing.sm },
  detailsTitle: { flex: 1, fontFamily: fontFamily.semibold, fontWeight: '600' },
  assumptions: { gap: spacing.md, paddingBottom: spacing.sm },
  assumptionRow: { flexDirection: 'row', gap: spacing.sm },
  assumptionText: { flex: 1 },
});
