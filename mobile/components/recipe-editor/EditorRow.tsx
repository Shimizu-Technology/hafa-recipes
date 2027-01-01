import { useContext, type ReactNode } from 'react';
import { StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { layout, spacing } from '@/constants/Colors';
import { iconSize } from '@/lib/largeText';

const ROW_ACTIONS = [{ name: 'moveUp', label: 'Move up' }, { name: 'moveDown', label: 'Move down' }, { name: 'remove', label: 'Remove' }];

/** What can be done with an ingredient, a step or a part, whether its row is open or closed. */
export type RowMoves = { canMoveUp: boolean; canMoveDown: boolean; canRemove: boolean; onMove: (by: -1 | 1) => void; onRemove: () => void };

/** A line of the list. A tap opens it where it is. VoiceOver can move or remove it without opening it. */
export function ClosedRow({ number, text, detail, waiting, missing, accessibilityLabel, onOpen, moves, isHeading }: {
  number?: string;
  text: string;
  detail?: string;
  /** An amount someone suggested that nobody has looked at yet. */
  waiting?: string;
  /** What's still needed, in place of the words. */
  missing?: string;
  accessibilityLabel: string;
  onOpen: () => void;
  moves: RowMoves;
  isHeading?: boolean;
}) {
  const colors = useColors();
  const scale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  /** In large text a few words already take three lines, and the rest would be out of sight. */
  const lines = (most: number) => scale >= 1.3 ? undefined : most;
  /** The words need the whole row then: a long one like "cucumbers" splits beside a number or a wide gap. */
  const isLarge = scale >= 1.6;
  const pencil = <Ionicons name="pencil" size={isLarge ? 20 : iconSize(16, scale)} color={colors.textMuted} />;
  const available = ROW_ACTIONS.filter(({ name }) => name === 'moveUp' ? moves.canMoveUp : name === 'moveDown' ? moves.canMoveDown : moves.canRemove);
  return <TouchableOpacity style={[styles.closed, !!number && styles.numbered, isHeading && styles.heading, isLarge && styles.large]} onPress={onOpen} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityHint="Opens it to edit" accessibilityState={{ expanded: false }} accessibilityActions={available}
    onAccessibilityAction={({ nativeEvent: { actionName } }) => {
      if (actionName === 'remove') moves.onRemove();
      else if (actionName === 'moveUp') moves.onMove(-1);
      else if (actionName === 'moveDown') moves.onMove(1);
    }}>
    {/* Wide enough for "20.", so the words of every step start at the same place. In large text it goes above them,
        with the pencil. */}
    {number && !isLarge && <Text style={[styles.text, { minWidth: 28 * scale, color: colors.textSecondary }]}>{number}</Text>}
    <View style={styles.words}>
      {number && isLarge && <View style={styles.above}><Text style={[styles.text, { color: colors.textSecondary }]}>{number}</Text>{pencil}</View>}
      {!!text && <Text numberOfLines={isHeading ? undefined : lines(3)} style={[styles.text, isHeading && styles.headingText]}>{text}</Text>}
      {missing && <Text style={[styles.text, { color: colors.error }]}>{missing}</Text>}
      {!!detail && <Text numberOfLines={isHeading ? undefined : lines(2)} style={[styles.detail, { color: colors.textSecondary }]}>{detail}</Text>}
      {waiting && <Text style={[styles.detail, { color: colors.actionText }]}>{waiting}</Text>}
    </View>
    {!(number && isLarge) && <View style={styles.pencil}>{pencil}</View>}
  </TouchableOpacity>;
}

/** The open row's name and Done, its fields, and its buttons in words. */
export function OpenRow({ title, noun, children, onDone, moves, extra }: {
  title: string;
  /** For VoiceOver: "Move ingredient 3 up". */
  noun: string;
  children: ReactNode;
  onDone?: () => void;
  moves: RowMoves;
  extra?: ReactNode;
}) {
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions(), scale = fontScale * useContext(TextScaleContext);
  const action = (words: string, icon: 'arrow-up' | 'arrow-down' | 'trash-outline', label: string, can: boolean, onPress: () => void, color = colors.actionText) =>
    <TouchableOpacity onPress={onPress} disabled={!can} style={[styles.action, !can && styles.off]} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !can }}>
      <Ionicons name={icon} size={iconSize(18, scale)} color={can ? color : colors.textMuted} />
      <Text style={[styles.actionText, { color: can ? color : colors.textMuted }]}>{words}</Text>
    </TouchableOpacity>;
  const canDoAnything = moves.canMoveUp || moves.canMoveDown || moves.canRemove;
  return <View style={styles.open}>
    <View style={styles.top}>
      <Text accessibilityRole="header" fitWidth={width - 2 * layout.margin - 2 * spacing.md} style={[styles.title, { color: colors.textSecondary }]}>{title}</Text>
      {onDone && <TouchableOpacity onPress={onDone} style={styles.done} accessibilityRole="button" accessibilityLabel={`Done with ${noun}`}>
        <Text style={[styles.actionText, { color: colors.actionText }]}>Done</Text>
      </TouchableOpacity>}
    </View>
    {children}
    {canDoAnything || extra ? <View style={styles.actions}>
      {/* Together on a line, so a narrow phone never puts Up on one and Down on the next. */}
      {(moves.canMoveUp || moves.canMoveDown) && <View style={styles.actions}>
        {action('Move up', 'arrow-up', `Move ${noun} up`, moves.canMoveUp, () => moves.onMove(-1))}
        {action('Move down', 'arrow-down', `Move ${noun} down`, moves.canMoveDown, () => moves.onMove(1))}
      </View>}
      {extra}
      {moves.canRemove && action('Remove', 'trash-outline', `Remove ${noun}`, true, moves.onRemove, colors.error)}
    </View> : <View style={styles.end} />}
  </View>;
}

const styles = StyleSheet.create({
  closed: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: 12 },
  /** The number sits beside the first line, as in the recipe. */
  numbered: { alignItems: 'flex-start' },
  large: { gap: spacing.sm },
  above: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pencil: { alignSelf: 'center' },
  heading: { paddingHorizontal: 0, paddingTop: 0 },
  words: { flex: 1, gap: 2 },
  text: { fontSize: 17, lineHeight: 23 },
  headingText: { fontWeight: '600' },
  detail: { fontSize: 15, lineHeight: 20 },
  open: { paddingHorizontal: spacing.md, paddingTop: spacing.xs, paddingBottom: spacing.sm, gap: spacing.sm },
  top: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'space-between', gap: spacing.sm },
  title: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  done: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.lg },
  end: { height: spacing.xs },
  action: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  actionText: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '600' },
  off: { opacity: 0.5 },
});
