import { useEffect, useRef, useState, type RefObject } from 'react';
import { Stack, useNavigation, useRouter } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';
import { useAuth } from '@clerk/expo';
import { ActivityIndicator, FlatList, Platform, Pressable, View } from 'react-native';
import type { SearchBarCommands } from 'react-native-screens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import { Card, Input, Text, Button, useColors } from '@/components/Themed';
import { SignInBanner } from '@/components/SignInBanner';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { useRecipeCount, useSearchRecipes, useSearchPublicRecipes, useSavedRecipes } from '@/hooks/useRecipes';
import { useDebouncedSearchQuery } from '@/hooks/useDebouncedSearchQuery';
import { layout, typography } from '@/constants/Colors';
import { searchBarColors } from '@/lib/searchBarColors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import type { RecipeListItem } from '@/types/recipe';
import { getRecipeSourcePresentation } from '@/lib/recipeSource';

type SearchRow = { id: string; heading: 'My recipes' | 'Discover' } | { id: string; recipe: RecipeListItem };
export default function SearchRoute() {
  const generation = useRecipeOwnerGeneration();
  // Kept here, so a change of account while Search is open doesn't count as opening it again.
  const opened = useRef(false);
  return <LibrarySearch key={generation} opened={opened} />;
}
/** Where a result came from and how long it takes, or '' when neither is known. */
function rowDetails(row: { id: string; recipe: RecipeListItem }): string {
  const source = row.id.startsWith('public-') ? row.recipe.extractor_display_name : getRecipeSourcePresentation(row.recipe.source_type).label;
  return [source, row.recipe.total_time].filter(Boolean).join(' · ');
}

function LibrarySearch({ opened }: { opened: RefObject<boolean> }) {
  const colors = useColors();
  // iOS adds the home indicator's room itself; Android doesn't.
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom() + (Platform.OS === 'android' ? insets.bottom : 0);
  const router = useRouter();
  const active = useIsFocused();
  const { isSignedIn } = useAuth();
  const [query, setQuery] = useState('');
  // Session-only history retires with the account generation, along with the query.
  const [recent, setRecent] = useState<string[]>([]);
  const bar = useRef<SearchBarCommands>(null);
  // iOS ignores a focus while the screen is still sliding in, so the keyboard comes up once it has. Only as it opens:
  // coming back from a recipe, the results stay in view. A tap here first, on "Search by ingredient", keeps it away.
  const navigation = useNavigation();
  useEffect(() => {
    const on = (name: 'transitionStart' | 'transitionEnd', act: (closing: boolean) => void) =>
      navigation.addListener(name as never, ((event: { data?: { closing?: boolean } }) => act(Boolean(event.data?.closing))) as never);
    // A swipe back that she lets go of ends like an opening does, so starting to leave counts as opened too.
    const leaving = on('transitionStart', closing => { if (closing) opened.current = true; });
    const arrived = on('transitionEnd', closing => {
      if (opened.current || closing) return;
      opened.current = true;
      bar.current?.focus();
    });
    return () => { leaving(); arrived(); };
  }, [navigation, opened]);
  useEffect(() => { if (!active) { opened.current = true; bar.current?.blur(); } }, [active, opened]);
  const remember = () => { const text = query.trim(); if (text) setRecent(rows => [text, ...rows.filter(row => row.toLowerCase() !== text.toLowerCase())].slice(0, 6)); };
  const chooseRecent = (text: string) => { setQuery(text); bar.current?.setText(text); bar.current?.focus(); };
  const debounced = useDebouncedSearchQuery(query);
  const { data: count } = useRecipeCount(undefined, active && Boolean(isSignedIn));
  const { total: savedTotal } = useSavedRecipes(active && Boolean(isSignedIn));
  const term = debounced.trim();
  const search = useSearchRecipes({ query: term, ownership: 'all' }, active && Boolean(isSignedIn && term));
  const discover = useSearchPublicRecipes({ query: term }, active && Boolean(term));
  const waiting = query.trim() !== term;
  const libraryTotal = (count?.count ?? 0) + (savedTotal ?? 0);
  const placeholder = isSignedIn && libraryTotal > 0 ? `Search ${libraryTotal} recipes` : 'Search recipes';
  const rows: SearchRow[] = query.trim() ? [
    ...(isSignedIn ? [{ id: 'my-heading', heading: 'My recipes' } as SearchRow] : []),
    ...(!waiting && isSignedIn ? search.recipes.map(recipe => ({ id: `my-${recipe.id}`, recipe })) : []),
    { id: 'discover-heading', heading: 'Discover' },
    ...(!waiting ? discover.recipes.map(recipe => ({ id: `public-${recipe.id}`, recipe })) : []),
  ] : [];
  const status = (scope: 'My recipes' | 'Discover') => {
    const result = scope === 'My recipes' ? search : discover;
    if (scope === 'My recipes' && !isSignedIn) return null;
    if (waiting || result.isFetching && !result.recipes.length) return <ActivityIndicator accessibilityLabel={`Searching ${scope}`} color={colors.tint} />;
    if (result.isError) return <><Text>Could not search {scope === 'My recipes' ? 'your library' : 'Discover'}.</Text><Button title="Try again" variant="secondary" onPress={() => void result.refetch()} /></>;
    if (!result.recipes.length) return <Text style={{ color: colors.textSecondary }}>No recipes found.</Text>;
    return null;
  };
  return <>
    {Platform.OS !== 'web' && <Stack.SearchBar ref={bar} {...searchBarColors(colors)} autoFocus placement="stacked" placeholder={placeholder} hideWhenScrolling={false} onChangeText={event => setQuery(event.nativeEvent.text)} onSearchButtonPress={remember} onCancelButtonPress={() => setQuery('')} />}
    <FlatList<SearchRow>
      contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ width: '100%', maxWidth: 720, alignSelf: 'center', padding: layout.margin, gap: 12, paddingBottom: 32 + pillRoom }}
      data={rows} keyExtractor={item => item.id}
      ListHeaderComponent={<View style={{ gap: 16 }}>
        {Platform.OS === 'web' && <Input value={query} onChangeText={setQuery} onSubmitEditing={remember} accessibilityLabel="Search library recipes" placeholder={placeholder} autoFocus returnKeyType="search" />}
        {!isSignedIn && <SignInBanner message="Sign in to search your library" />}
        {!query.trim() && <>
          {recent.length > 0 && <View><Text style={typography.headline}>Recent searches</Text>{recent.map(text => <Pressable key={text} accessibilityRole="button" onPress={() => chooseRecent(text)} style={{ minHeight: 44, justifyContent: 'center' }}><Text>{text}</Text></Pressable>)}<Button title="Clear recent searches" variant="ghost" onPress={() => setRecent([])} /></View>}
          <Pressable accessibilityRole="button" onPress={() => router.push('/ingredient-search')} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: colors.actionText }}>Search by ingredient</Text></Pressable>
        </>}
      </View>}
      renderItem={({ item }) => 'heading' in item ? <View style={{ gap: 12, marginTop: 8 }}><Text style={typography.headline}>{item.heading}</Text>{status(item.heading)}</View> : <Card noPadding><Pressable accessibilityRole="button" accessibilityLabel={item.recipe.title} onPress={() => { remember(); router.push(`/recipe/${item.recipe.id}`); }} style={({ pressed }) => ({ flexDirection: 'row', gap: 12, alignItems: 'flex-start', minHeight: 80, paddingHorizontal: 16, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
        <RecipeThumbnail uri={item.recipe.thumbnail_url} accessible={false} placeholderIconSize={22} style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: colors.surface2 }} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}><Text style={typography.cardTitle}>{item.recipe.title}</Text>{rowDetails(item) ? <Text style={{ ...typography.footnote, color: colors.textSecondary }}>{rowDetails(item)}</Text> : null}</View>
      </Pressable></Card>}
      onEndReached={() => { if (waiting || !query.trim()) return; if (!search.isFetching && isSignedIn && search.hasNextPage) void search.fetchNextPage(); if (!discover.isFetching && discover.hasNextPage) void discover.fetchNextPage(); }}
      ListFooterComponent={search.isFetchingNextPage || discover.isFetchingNextPage ? <ActivityIndicator accessibilityLabel="Loading more recipes" /> : null}
    />
  </>;
}
