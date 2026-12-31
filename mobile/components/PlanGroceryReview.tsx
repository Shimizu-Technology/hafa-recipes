import { useContext, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View as RNView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Ionicons from '@/components/Icon';
import { Button, Text, TextScaleContext, View, useColors } from '@/components/Themed';
import { fontWeight, layout, radius, spacing } from '@/constants/Colors';
import { itemsToSkip, lineDetails, lineTitle, linesLeftOut, spokenDays } from '@/lib/planGroceries';
import { spokenQuantity } from '@/lib/quantityPresentation';
import type { PlanGroceryReview as Review } from '@/types/recipe';

/** What a stretch of the plan needs, one line per thing to buy. Uncheck what's at home, then add the rest. */
export function PlanGroceryReview({ visible, days, review, pendingSkip, isError, canConfirm, isAdding, onRetry, onConfirm, onClose }: {
  visible: boolean;
  /** "Fri to Sun" */
  days: string;
  review: Review | undefined;
  /** An addition that may already have reached the server: its choices can't change until it's confirmed. */
  pendingSkip: number[] | null;
  isError: boolean;
  canConfirm: boolean;
  isAdding: boolean;
  onRetry: () => void;
  onConfirm: (skip: number[]) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // The tick stays level with the first line of its item at every text size.
  const tickOffset = (24 * useWindowDimensions().fontScale * useContext(TextScaleContext) - 24) / 2;
  // The cook's own choices belong to one exact review; a changed plan starts from the suggested ones again.
  const [choice, setChoice] = useState<{ token: string; leftOut: Set<number> } | null>(null);
  // Closing forgets them too: next time, what was just added has to start unticked.
  useEffect(() => { if (!visible) setChoice(null); }, [visible]);
  const lines = review?.lines ?? [];
  const locked = pendingSkip !== null || isAdding;
  const leftOut = !review ? new Set<number>()
    : pendingSkip ? new Set(lines.flatMap((line, index) => (line.items.every((item) => pendingSkip.includes(item)) ? [index] : [])))
      : choice?.token === review.preview_token ? choice.leftOut : new Set(linesLeftOut(review));
  const count = lines.length - leftOut.size;
  const addedBefore = (index: number) => Boolean(review?.on_list?.some((entry) => entry.line === index && entry.same_recipes));
  const allOnList = lines.some((_, index) => addedBefore(index)) && lines.every((line, index) => line.at_home || addedBefore(index));
  const toggle = (index: number) => {
    if (!review) return;
    const next = new Set(leftOut);
    if (!next.delete(index)) next.add(index);
    setChoice({ token: review.preview_token, leftOut: next });
  };

  const heading = <Text accessibilityRole="header" accessibilityLabel={spokenDays(`Groceries for ${days}`)} style={[styles.title, { color: colors.text }]}>{`Groceries for ${days}`}</Text>;

  return (
    <Modal visible={visible} onRequestClose={() => { if (!isAdding) onClose(); }} animationType="slide" presentationStyle="pageSheet">
      <View style={[styles.sheet, { backgroundColor: colors.background, paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        {lines.length === 0 && heading}
        {!review && !isError && <ActivityIndicator accessibilityLabel="Loading groceries" style={styles.loading} />}
        {isError && <>
          <Text accessibilityRole="alert" style={[styles.summary, { color: colors.textSecondary }]}>Couldn’t load the latest groceries. Check your connection.</Text>
          <Button title="Try again" variant="secondary" onPress={onRetry} />
        </>}
        {review && lines.length === 0 && <Text style={[styles.summary, { color: colors.textSecondary }]}>
          {review.recipes_processed ? 'These recipes don’t list any ingredients.' : `Nothing is planned for ${days}.`}
        </Text>}
        {review && lines.length > 0 && <>
          {/* The heading scrolls with the list, so large text leaves room for the items. */}
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
          {heading}
          <Text style={[styles.summary, { color: colors.textSecondary }]}>
            {pendingSkip ? 'This may not have reached your list yet. Add it again to be sure. Nothing is added twice.'
              : allOnList ? 'You already added these days. Check anything you need more of.' : 'Uncheck what you already have.'}
          </Text>
            <RNView style={[styles.group, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}>
              {lines.map((line, index) => {
                const ticked = !leftOut.has(index);
                const title = lineTitle(line);
                const details = lineDetails(line, review, index, allOnList);
                return (
                  <TouchableOpacity key={index} onPress={() => toggle(index)} disabled={locked} activeOpacity={0.7}
                    accessibilityRole="checkbox" accessibilityState={{ checked: ticked, disabled: locked }}
                    accessibilityLabel={spokenQuantity(`${title}. ${details.replace(/\n| · /g, '. ')}`)}
                    style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline }]}>
                    <Ionicons name={ticked ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={ticked ? colors.actionText : colors.textSecondary} style={{ marginTop: tickOffset }} />
                    <RNView style={styles.words}>
                      <Text style={[styles.name, { color: ticked ? colors.text : colors.textSecondary }]}>{title}</Text>
                      <Text style={[styles.details, { color: colors.textSecondary }]}>{details}</Text>
                    </RNView>
                  </TouchableOpacity>
                );
              })}
            </RNView>
          </ScrollView>
          <Button pinned title={isAdding ? 'Adding…' : count === 0 ? 'Check what you need' : `Add ${count} ${count === 1 ? 'item' : 'items'}`}
            disabled={isAdding || !canConfirm || count === 0} onPress={() => onConfirm(pendingSkip ?? itemsToSkip(review, leftOut))} />
        </>}
        <Button pinned title="Close" variant="secondary" disabled={isAdding} onPress={onClose} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, paddingHorizontal: layout.margin, paddingTop: spacing.lg, gap: spacing.sm },
  title: { fontSize: 22, lineHeight: 28, fontWeight: fontWeight.bold },
  loading: { paddingVertical: spacing.xl },
  summary: { fontSize: 15, lineHeight: 20, marginBottom: spacing.sm },
  list: { flex: 1 },
  listContent: { gap: spacing.sm, paddingBottom: spacing.md },
  group: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 56, paddingHorizontal: spacing.md, paddingVertical: 12 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontSize: 17, lineHeight: 24 },
  details: { fontSize: 15, lineHeight: 20 },
});
