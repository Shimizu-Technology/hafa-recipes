import { useContext, useEffect, useRef } from 'react';
import Ionicons from '@/components/Icon';
import { ActionSheetIOS, Alert, Animated, Easing, Platform, Pressable, StyleSheet, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Text, TextScaleContext, useColors } from '@/components/Themed';
import { layout } from '@/constants/Colors';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { sectionProgressLabel } from '@/lib/groceryCollapse';
import { iconSize } from '@/lib/largeText';
import type { GrocerySection } from '@/lib/grocerySections';

type MenuAction = { text: string; onPress?: () => void; style?: 'cancel' | 'destructive' };
type Props = {
  onShowMenu?: (actions: MenuAction[]) => void;
  /** Counts come from the whole list, so a filtered view still shows what is left. */
  section: GrocerySection;
  isCollapsed: boolean;
  /** False while searching: every match stays visible. */
  isCollapsible?: boolean;
  onToggle: () => void;
  onOpenRecipe?: (id: string) => void;
  onClearSection?: () => void;
  /** Position in the one grocery sheet: the first header rounds its top, a collapsed last one its bottom. */
  first?: boolean;
  last?: boolean;
};

/**
 * A recipe's row in the grocery sheet. Tapping anywhere on it folds or unfolds
 * the recipe's items; the chevron sits in the checkbox column so titles line
 * up with item names. Less common actions live behind "…" or a long press.
 */
export function GrocerySectionHeader({ section, isCollapsed, isCollapsible = true, onToggle, onOpenRecipe, onClearSection, onShowMenu, first = false, last = false }: Props) {
  const colors = useColors();
  const reduceMotion = useReduceMotion();
  const { fontScale, width } = useWindowDimensions();
  const textScale = useContext(TextScaleContext);
  // At accessibility sizes the count moves under the title instead of squeezing it.
  const stacked = fontScale * textScale >= 1.35;
  const glyph = iconSize(20, fontScale * textScale);
  // Tall accessibility-size headers keep their controls beside the middle of the title's first line, which long words hold to about 2.6x.
  const pinTop = { alignSelf: 'flex-start' as const, minHeight: Math.max(44, 22 * Math.min(fontScale * textScale, 2.6)) };
  const { title } = section;
  const progress = sectionProgressLabel(section);
  const folded = isCollapsible && isCollapsed;
  const room = Math.max(section.room ?? 0, section.totalCount);

  const rotation = useRef(new Animated.Value(folded ? 0 : 1)).current;
  useEffect(() => {
    const toValue = folded ? 0 : 1;
    if (reduceMotion) rotation.setValue(toValue);
    else Animated.timing(rotation, { toValue, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [folded, reduceMotion, rotation]);
  const rotate = rotation.interpolate({ inputRange: [0, 1], outputRange: ['-90deg', '0deg'] });

  const actions: MenuAction[] = [];
  if (section.recipeId && onOpenRecipe) actions.push({ text: 'Open recipe', onPress: () => onOpenRecipe(section.recipeId!) });
  if (section.recipeId && onClearSection) actions.push({ text: 'Remove recipe items', style: 'destructive', onPress: onClearSection });
  const hasMenu = actions.length > 0;
  const openMenu = () => {
    if (!hasMenu) return;
    const options = [...actions, { text: 'Cancel', style: 'cancel' as const }];
    const menuTitle = `${title} · ${section.checkedCount} of ${section.totalCount} checked`;
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: menuTitle, options: options.map(action => action.text), cancelButtonIndex: options.length - 1, destructiveButtonIndex: options.findIndex(action => action.style === 'destructive') }, index => options[index]?.onPress?.());
    else if (onShowMenu) onShowMenu(options);
    else Alert.alert(menuTitle, undefined, options);
  };

  const label = <View style={[styles.labelRow, stacked && styles.labelStacked]}>
    {/* At the largest sizes the title takes the lines it needs, and stops growing where its longest word would break:
        beside it are the page margins, the chevron column and the "…" button. */}
    <Text numberOfLines={stacked ? undefined : 2} fitWidth={stacked ? width - layout.margin * 2 - 64 - 44 : undefined} style={[styles.title, { color: colors.text }]}>{title}</Text>
    <View style={!stacked && styles.countInline}>
      {/* "13 left" turns into "12 of 13 left" on the first tick. The longer one's room is kept from the start, so the
          title never wraps to a second line and moves the rows under the finger, also when someone else takes items off. */}
      {!stacked && <Text numberOfLines={1} accessibilityElementsHidden importantForAccessibility="no" style={[styles.count, styles.held]}>{`${room} of ${room} left`}</Text>}
      <Text numberOfLines={1} style={[styles.count, { color: colors.accent, backgroundColor: colors.accentSoft }, !stacked && styles.countOver]}>{progress}</Text>
    </View>
  </View>;

  return <View style={[styles.row, { backgroundColor: colors.sectionBand },
    first ? styles.firstRow : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
    !(last && folded) && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
    last && folded && styles.lastFoldedRow]}>
    {isCollapsible
      ? <Pressable onPress={onToggle} onLongPress={hasMenu ? openMenu : undefined} delayLongPress={350}
        accessibilityRole="button" accessibilityState={{ expanded: !folded }}
        accessibilityLabel={`${title}, ${progress}`}
        accessibilityHint={folded ? 'Shows these items' : 'Hides these items'}
        style={({ pressed }) => [styles.toggle, pressed && { backgroundColor: colors.surface2 }]}>
        <View style={[styles.chevron, stacked && pinTop]}>
          <Animated.View style={{ transform: [{ rotate }] }}>
            <Ionicons name="chevron-down" size={glyph} color={colors.textSecondary} />
          </Animated.View>
        </View>
        {label}
      </Pressable>
      : <View accessible accessibilityRole="header" accessibilityLabel={`${title}, ${progress}`} style={styles.toggle}>
        <View style={[styles.chevron, stacked && pinTop]} />
        {label}
      </View>}
    {/* Every header keeps this column so the counts line up. */}
    {hasMenu
      ? <TouchableOpacity onPress={openMenu} accessibilityRole="button" accessibilityLabel={`More actions for ${title}`} style={[styles.menu, stacked && pinTop]}>
        <Ionicons name="ellipsis-horizontal" size={glyph} color={colors.textSecondary} />
      </TouchableOpacity>
      : <View style={styles.menu} />}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch', paddingRight: 4, overflow: 'hidden' },
  firstRow: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  lastFoldedRow: { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  toggle: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingVertical: 8, paddingLeft: 6 },
  // Same 44pt column and 60pt text inset as the item checkboxes below.
  chevron: { width: 44, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  labelRow: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  labelStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 4 },
  title: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  // Digits of one width, so "2 of 3 left" fits the room "3 of 3 left" holds.
  count: { fontSize: 13, lineHeight: 18, fontWeight: '600', fontVariant: ['tabular-nums'], paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  countInline: { marginLeft: 'auto', paddingLeft: 8, flexShrink: 0 },
  countOver: { position: 'absolute', right: 0 },
  held: { opacity: 0, paddingHorizontal: 9 },
  menu: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
