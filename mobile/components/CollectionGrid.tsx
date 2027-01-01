import { useContext } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Ionicons from '@/components/Icon';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import { EmptyState } from '@/components/EmptyState';
import { Button, Text, TextScaleContext, useColors } from '@/components/Themed';
import { fontFamily, layout } from '@/constants/Colors';
import type { Collection } from '@/types/recipe';

const GAP = layout.gridGap;
const SIDE = layout.margin;

function useTileWidth() {
  const { width, fontScale } = useWindowDimensions();
  const content = Math.min(width, 720) - SIDE * 2;
  // One column once the phone's text size, or it and the app's together, is too big for half the width.
  const appScale = useContext(TextScaleContext);
  const large = fontScale >= 1.3 || fontScale * appScale >= 1.35;
  return { width: large ? content : (content - GAP) / 2, large };
}

const recipeCount = (count: number) => `${count} ${count === 1 ? 'recipe' : 'recipes'}`;

/** A square cover: one wide photo over two half photos, or fewer photos filling the space. */
function Mosaic({ thumbnails }: { thumbnails: string[] }) {
  const colors = useColors();
  if (!thumbnails.length) {
    return <View style={[styles.cover, styles.empty, { backgroundColor: colors.placeholder }]}>
      <Ionicons name="folder-open-outline" size={28} color={colors.placeholderInk} />
    </View>;
  }
  const photo = (uri: string, style: object) => <RecipeThumbnail uri={uri} accessible={false} placeholderIconSize={20} style={[style, { backgroundColor: colors.surface2 }]} />;
  if (thumbnails.length === 1) return <View style={styles.cover}>{photo(thumbnails[0], styles.fill)}</View>;
  const [top, ...rest] = thumbnails;
  return <View style={[styles.cover, styles.stack]}>
    {photo(top, styles.top)}
    <View style={styles.bottomRow}>
      {rest.slice(0, 2).map((uri, index) => <View key={`${uri}-${index}`} style={styles.half}>{photo(uri, styles.fill)}</View>)}
    </View>
  </View>;
}

export function CollectionCard({ collection, onPress }: { collection: Collection; onPress: () => void }) {
  const colors = useColors();
  const { width } = useTileWidth();
  const { fontScale } = useWindowDimensions();
  const thumbnails = (collection.preview_thumbnails ?? []).filter((uri): uri is string => Boolean(uri?.trim()));
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${collection.name}, ${recipeCount(collection.recipe_count)}`}
    testID={`collection-${collection.id}`} style={({ pressed }) => [{ width, opacity: pressed ? 0.75 : 1 }]}>
    <Mosaic thumbnails={thumbnails} />
    <Text numberOfLines={fontScale >= 1.3 ? 4 : 2} style={[styles.title, { color: colors.text }]}>{collection.name}</Text>
    <Text style={[styles.count, { color: colors.textSecondary }]}>{recipeCount(collection.recipe_count)}</Text>
  </Pressable>;
}

export function NewCollectionTile({ onPress }: { onPress: () => void }) {
  const colors = useColors();
  const { width, large } = useTileWidth();
  const plus = <View style={[styles.plus, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}><Ionicons name="add" size={26} color={colors.text} /></View>;
  // One column wide, an empty square would push every collection off the first screen, so it is a row instead.
  if (large) return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="New collection" testID="new-collection"
    style={({ pressed }) => [styles.newRow, styles.dashed, { width, borderColor: colors.border, opacity: pressed ? 0.75 : 1 }]}>
    {plus}
    <Text style={[styles.newRowText, { color: colors.text }]}>New collection</Text>
  </Pressable>;
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="New collection" testID="new-collection"
    style={({ pressed }) => [{ width, opacity: pressed ? 0.75 : 1 }]}>
    <View style={[styles.cover, styles.empty, styles.dashed, { borderColor: colors.border }]}>
      {plus}
    </View>
    <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>New collection</Text>
  </Pressable>;
}

/** Two-column collection covers with a "New collection" tile first, or what a collection is for until there is one. */
export function CollectionGrid({ collections, onOpen, onCreate }: { collections: Collection[]; onOpen: (collection: Collection) => void; onCreate: () => void }) {
  if (!collections.length) return <EmptyState drawing="collections" title="Keep family recipes together"
    body="Make a collection for Sunday dinners, fiesta food, or the recipes you grew up with.">
    <Button title="New collection" onPress={onCreate} style={styles.create} />
  </EmptyState>;
  return <View style={styles.grid}>
    <NewCollectionTile onPress={onCreate} />
    {collections.map(collection => <CollectionCard key={collection.id} collection={collection} onPress={() => onOpen(collection)} />)}
  </View>;
}

const styles = StyleSheet.create({
  create: { minWidth: 220 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GAP, rowGap: 24 },
  cover: { width: '100%', aspectRatio: 1, borderRadius: 12, overflow: 'hidden' },
  stack: { gap: 2 },
  fill: { width: '100%', height: '100%' },
  top: { width: '100%', flex: 1.2 },
  bottomRow: { flex: 1, flexDirection: 'row', gap: 2 },
  half: { flex: 1 },
  empty: { alignItems: 'center', justifyContent: 'center' },
  dashed: { borderWidth: 1, borderStyle: 'dashed' },
  newRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12 },
  newRowText: { flex: 1, fontSize: 15, lineHeight: 20, fontFamily: fontFamily.semibold },
  plus: { width: 48, height: 48, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  title: { marginTop: 10, fontSize: 15, lineHeight: 20, fontFamily: fontFamily.semibold },
  count: { fontSize: 13, lineHeight: 18 },
});
