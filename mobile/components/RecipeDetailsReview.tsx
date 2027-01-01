import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { TextInput } from '@/components/Themed';
import { recipeScope, assertRecipeScope, scopedRecipeKey, ownerQueryClient } from '@/lib/recipeQueryScope';
import { getIngredientAmount, formatIngredientAmount, hasStatedIngredientAmount, normalizeIngredientUnit } from '@/lib/recipeTrust';
import { useEffect, useRef, useState } from 'react';
import {
  Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSheetTop } from '@/hooks/useSheetTop';
import { useQueryClient } from '@tanstack/react-query';
import Ionicons from '@/components/Icon';
import { spokenQuantity } from '@/lib/quantityPresentation';

import { Button, Text, useColors } from '@/components/Themed';
import { fontFamily } from '@/constants/Colors';
import { api } from '@/lib/api';
import { getApiErrorMessage } from '@/lib/apiErrorMessage';
import { buildRecipeIssueEdit, getIssueIngredient, getRecipeReviewIssues } from '@/lib/recipeReviewIssues';
import type { Recipe } from '@/types/recipe';

/** An optional, short review of the uncertainties on an already-saved recipe. */
export function RecipeDetailsReview({ recipe, onClose, onOpenSource, onEdit }: {
  recipe: Recipe;
  onClose: () => void;
  onOpenSource?: () => void;
  onEdit: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const sheetTop = useSheetTop();
  const creationScope = recipeScope();
  const editRecipe = api.editRecipe;
  const queryClient = ownerQueryClient(useQueryClient(), creationScope);
  // Keep the content revision and field paths together even if a background refetch finishes.
  const [snapshot] = useState(recipe);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [units, setUnits] = useState<Record<string, string>>({});
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [dismissedEstimates, setDismissedEstimates] = useState<Set<string>>(new Set());
  const [resolvedIssues, setResolvedIssues] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const issues = getRecipeReviewIssues(snapshot);
  // A unit the cook changed and that still differs from the saved one. Its controls stay
  // on screen while it is pending, so it is never saved from a hidden field.
  const unitChanged = (path: string | undefined) => {
    if (!path || !(path in units) || !issues.some(issue => issue.path === path)) return false;
    const ingredient = getIssueIngredient(snapshot, path);
    return !!ingredient && normalizeIngredientUnit(units[path]) !== normalizeIngredientUnit(ingredient.unit);
  };
  const hasChanges = Object.values(quantities).some(value => value.trim())
    || Object.keys(units).some(unitChanged)
    || accepted.size > 0
    || dismissedEstimates.size > 0
    || resolvedIssues.size > 0;

  const clearTypedAmount = (path: string) => {
    setQuantities(current => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
    setUnits(current => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  };

  const close = () => { if (!savingRef.current) onClose(); };
  const save = async () => {
    if (savingRef.current) return;
    if (!hasChanges) { onClose(); return; }
    savingRef.current = true;
    setSaving(true);
    try {
      const edit = buildRecipeIssueEdit(snapshot, quantities, accepted, resolvedIssues, units, dismissedEstimates);
      const unitCorrected = !!edit.components?.some((component, ci) => component.ingredients.some(
        (ingredient, ii) => ingredient.unit !== snapshot.extracted.components[ci].ingredients[ii].unit,
      ));
      if (!edit.verified_paths?.length && !edit.resolved_issue_ids?.length && !unitCorrected) { onClose(); return; }
      const updated = await editRecipe(snapshot.id, edit);
      if (!mountedRef.current) return;
      assertRecipeScope(creationScope);
      queryClient.setQueryData(scopedRecipeKey(['recipes', 'detail', snapshot.id]), updated);
      queryClient.setQueryData(scopedRecipeKey(['recipe', snapshot.id]), updated);
      for (const key of ['recipes', 'savedRecipes', 'discover', 'recipeVersions', 'mealPlans', 'extractionJobs']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      onClose();
    } catch (error) {
      if (mountedRef.current) Alert.alert('Couldn’t save changes', getApiErrorMessage(error, 'Your changes are still here. Try again when you’re connected.'));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <KeyboardAvoidingView
        style={[styles.screen, { backgroundColor: colors.background }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top : 0}
      >
        <View style={[styles.header, { paddingTop: Math.max(sheetTop, 16), borderBottomColor: colors.border }]}>
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.title, { color: colors.text }]}>Check details</Text>
          <TouchableOpacity onPress={close} disabled={saving} style={styles.close} accessibilityRole="button" accessibilityLabel="Close optional review">
            <Ionicons name="close" size={24} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.intro, { color: colors.textSecondary }]}>Your recipe is already saved. Change anything you can confirm, or leave it for later.</Text>
          {issues.map((issue, index) => {
            const ingredient = getIssueIngredient(snapshot, issue.path);
            const amount = ingredient ? getIngredientAmount(ingredient) : null;
            const suggestion = ingredient && !hasStatedIngredientAmount(ingredient.quantity) ? ingredient.siteSuggestion : null;
            // Checked only when Save would store exactly the suggestion: compare the unit that
            // is shown and saved, and not while an estimate's unit still needs confirming.
            const unitOverridden = !!issue.path && issue.path in units;
            const savedUnit = unitOverridden ? normalizeIngredientUnit(units[issue.path!]) : normalizeIngredientUnit(ingredient?.unit);
            const usingSuggestion = !!suggestion && !!issue.path
              && quantities[issue.path]?.trim() === suggestion.quantity
              && savedUnit === normalizeIngredientUnit(suggestion.unit)
              && !(amount?.isEstimate && amount.unit && !normalizeIngredientUnit(ingredient?.unit) && !unitOverridden);
            return (
              <View key={issue.path ?? `source-${index}`} style={[styles.issue, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}>
                <Text style={[styles.issueTitle, { color: colors.text }]}>{ingredient?.name ?? 'Source details'}</Text>
                <Text style={[styles.message, { color: colors.textSecondary }]}>
                  {amount?.isEstimate ? 'Amount wasn’t stated in the source.' : issue.message}
                </Text>
                {ingredient && issue.path && (
                  <>
                    <TextInput
                      style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
                      value={quantities[issue.path] ?? ''}
                      onChangeText={value => {
                        setQuantities(current => ({ ...current, [issue.path!]: value }));
                        if (value.trim()) {
                          setAccepted(current => {
                            if (!current.has(issue.path!)) return current;
                            const next = new Set(current);
                            next.delete(issue.path!);
                            return next;
                          });
                          setDismissedEstimates(current => {
                            if (!current.has(issue.path!)) return current;
                            const next = new Set(current);
                            next.delete(issue.path!);
                            return next;
                          });
                        }
                      }}
                      placeholder="Amount from the source"
                      placeholderTextColor={colors.textMuted}
                      accessibilityLabel={`Amount for ${ingredient.name}`}
                      editable={!saving}
                    />
                    {suggestion && (
                      <View style={[styles.suggestionBox, { backgroundColor: colors.background, borderColor: colors.border }]}>
                        <Text
                          accessibilityLabel={spokenQuantity(`Suggested amount from ${suggestion.site}: ${formatIngredientAmount(suggestion.quantity, suggestion.unit)}. The post didn’t say this amount.`)}
                          style={[styles.message, { color: colors.textSecondary }]}
                        >
                          {`From ${suggestion.site} · ${formatIngredientAmount(suggestion.quantity, suggestion.unit)}`}
                        </Text>
                        <TouchableOpacity
                          style={styles.accept} disabled={saving}
                          onPress={() => {
                            // Toggle in place: the box keeps its size, so nothing below it moves.
                            if (usingSuggestion) { clearTypedAmount(issue.path!); return; }
                            setQuantities(current => ({ ...current, [issue.path!]: suggestion.quantity }));
                            setUnits(current => {
                              if (suggestion.unit) return { ...current, [issue.path!]: suggestion.unit };
                              // Unitless: show no unit. Keep an explicit "No unit" and override a source or
                              // estimate unit; with nothing to override, leave the "No unit" button as it is.
                              const shownUnit = normalizeIngredientUnit(ingredient.unit) || (amount?.isEstimate && amount.unit);
                              if (!(issue.path! in current) && !shownUnit) return current;
                              return { ...current, [issue.path!]: '' };
                            });
                            for (const clear of [setAccepted, setDismissedEstimates]) {
                              clear(current => {
                                if (!current.has(issue.path!)) return current;
                                const next = new Set(current);
                                next.delete(issue.path!);
                                return next;
                              });
                            }
                          }}
                          accessibilityRole="checkbox" accessibilityState={{ checked: usingSuggestion }}
                          accessibilityLabel={spokenQuantity(`Use ${formatIngredientAmount(suggestion.quantity, suggestion.unit)} from ${suggestion.site} for ${ingredient.name}`)}
                        >
                          <Ionicons name={usingSuggestion ? 'checkbox' : 'square-outline'} size={22} color={colors.actionText} />
                          <Text style={[styles.acceptText, { color: colors.text }]}>Use this amount</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                    {(!!quantities[issue.path]?.trim() || !!suggestion || unitChanged(issue.path)) && (
                      <View style={styles.unitCorrection}>
                        <Text style={[styles.message, { color: colors.textSecondary }]}>Unit from the source</Text>
                        <View style={styles.unitRow}>
                          <TextInput
                            style={[styles.input, styles.unitInput, { color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
                            value={units[issue.path] ?? normalizeIngredientUnit(ingredient.unit) ?? ''}
                            onChangeText={value => setUnits(current => ({ ...current, [issue.path!]: value }))}
                            placeholder={amount?.isEstimate && amount.unit ? `e.g. ${amount.unit}` : 'e.g. cups, tsp'}
                            placeholderTextColor={colors.textMuted}
                            accessibilityLabel={`Unit for ${ingredient.name}`}
                            editable={!saving}
                            autoCapitalize="none"
                          />
                          <TouchableOpacity
                            style={styles.noUnit}
                            disabled={saving}
                            onPress={() => setUnits(current => ({ ...current, [issue.path!]: '' }))}
                            accessibilityRole="button"
                            accessibilityState={{ selected: units[issue.path] === '' }}
                            accessibilityLabel={`No unit for ${ingredient.name}`}
                          >
                            <Text style={{ color: colors.actionText }}>{units[issue.path] === '' ? 'No unit selected' : 'No unit'}</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}
                    {amount?.isEstimate && (
                      <View style={[styles.suggestionBox, { backgroundColor: colors.background, borderColor: colors.border }]}>
                        <Text
                          accessibilityLabel={spokenQuantity(`Optional suggestion: ${formatIngredientAmount(amount.quantity, amount.unit)} · AI estimate${amount.reason ? ` ${amount.reason}` : ''}`)}
                          style={[styles.message, { color: colors.textSecondary }]}
                        >
                          {`Optional suggestion · ${formatIngredientAmount(amount.quantity, amount.unit)} · AI estimate${amount.reason ? `\n${amount.reason}` : ''}`}
                        </Text>
                        <TouchableOpacity
                          style={styles.accept} disabled={saving}
                          onPress={() => {
                            const selecting = !accepted.has(issue.path!);
                            if (selecting) {
                              clearTypedAmount(issue.path!);
                              setDismissedEstimates(current => {
                                if (!current.has(issue.path!)) return current;
                                const next = new Set(current);
                                next.delete(issue.path!);
                                return next;
                              });
                            }
                            setAccepted(current => {
                              const next = new Set(current);
                              if (next.has(issue.path!)) next.delete(issue.path!); else next.add(issue.path!);
                              return next;
                            });
                          }}
                          accessibilityRole="checkbox" accessibilityState={{ checked: accepted.has(issue.path) }}
                          accessibilityLabel={`Keep AI estimate for ${ingredient.name}`}
                        >
                          <Ionicons name={accepted.has(issue.path) ? 'checkbox' : 'square-outline'} size={22} color={colors.actionText} />
                          <Text style={[styles.acceptText, { color: colors.text }]}>Keep AI estimate</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                    <TouchableOpacity
                      style={styles.accept} disabled={saving}
                      onPress={() => {
                        if (amount?.isEstimate) {
                          const dismissing = !dismissedEstimates.has(issue.path!);
                          if (dismissing) {
                            clearTypedAmount(issue.path!);
                            setAccepted(current => {
                              if (!current.has(issue.path!)) return current;
                              const next = new Set(current);
                              next.delete(issue.path!);
                              return next;
                            });
                          }
                          setDismissedEstimates(current => {
                            const next = new Set(current);
                            if (next.has(issue.path!)) next.delete(issue.path!); else next.add(issue.path!);
                            return next;
                          });
                        } else {
                          const accepting = !accepted.has(issue.path!);
                          if (accepting) clearTypedAmount(issue.path!);
                          setAccepted(current => {
                            const next = new Set(current);
                            if (next.has(issue.path!)) next.delete(issue.path!); else next.add(issue.path!);
                            return next;
                          });
                        }
                      }}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: amount?.isEstimate ? dismissedEstimates.has(issue.path) : accepted.has(issue.path) }}
                      accessibilityLabel={`Confirm the source gives no amount for ${ingredient.name}`}
                    >
                      <Ionicons
                        name={(amount?.isEstimate ? dismissedEstimates.has(issue.path) : accepted.has(issue.path)) ? 'checkbox' : 'square-outline'}
                        size={22}
                        color={colors.actionText}
                      />
                      <Text style={[styles.acceptText, { color: colors.text }]}>
                        {amount?.isEstimate ? 'Leave blank (the source doesn’t give an amount)' : 'The source doesn’t give an amount'}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
                {issue.code === 'source_warning' && typeof issue.id === 'string' && (
                  <TouchableOpacity style={styles.accept} disabled={saving}
                    onPress={() => setResolvedIssues(current => {
                      const next = new Set(current);
                      if (next.has(issue.id!)) next.delete(issue.id!); else next.add(issue.id!);
                      return next;
                    })}
                    accessibilityRole="checkbox" accessibilityState={{ checked: resolvedIssues.has(issue.id) }}
                    accessibilityLabel={`Confirm you checked: ${issue.message}`}
                  >
                    <Ionicons name={resolvedIssues.has(issue.id) ? 'checkbox' : 'square-outline'} size={22} color={colors.actionText} />
                    <Text style={[styles.acceptText, { color: colors.text }]}>I checked this detail</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })}
          {onOpenSource && <Button title="Open original" onPress={onOpenSource} variant="secondary" disabled={saving} />}
          <TouchableOpacity onPress={onEdit} disabled={saving || hasChanges} style={styles.edit} accessibilityRole="button">
            <Text style={{ color: colors.textSecondary, textDecorationLine: 'underline' }}>Edit other recipe details</Text>
          </TouchableOpacity>
        </ScrollView>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16), borderTopColor: colors.border }]}>
          <Button title={hasChanges ? 'Save changes' : 'Done'} onPress={() => void save()} loading={saving} disabled={saving} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingBottom: 12, borderBottomWidth: 1 },
  title: { flexShrink: 1, fontFamily: fontFamily.recipeTitle, fontSize: 26, lineHeight: 32 },
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 24, gap: 20 },
  intro: { fontSize: 16, lineHeight: 24 },
  issue: { padding: 18, borderRadius: 16, borderWidth: 1, gap: 12 },
  issueTitle: { fontSize: 19, fontWeight: '600' },
  message: { fontSize: 15, lineHeight: 22 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 8, padding: 12, fontSize: 17 },
  unitCorrection: { gap: 8 },
  unitRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  unitInput: { flex: 1 },
  noUnit: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  suggestionBox: { padding: 12, borderRadius: 10, borderWidth: 1, gap: 8 },
  accept: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  acceptText: { flex: 1, fontSize: 14, lineHeight: 20 },
  edit: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  footer: { padding: 24, borderTopWidth: 1 },
});
