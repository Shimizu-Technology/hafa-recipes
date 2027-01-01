import { TextInput } from '@/components/Themed';
import RecipeChatModal from '@/components/RecipeChatModal';
import { HeaderAskButton, headerRightOptions } from '@/components/chrome/HeaderButton';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  StyleSheet,
  TouchableOpacity,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  View as RNView,
  Alert,
  Keyboard,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { useRouter, Stack, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { useAuth } from '@clerk/expo';

import { Chip, View, Text, useColors } from '@/components/Themed';
import { EmptyState } from '@/components/EmptyState';
import { useSearchByIngredients } from '@/hooks/useRecipes';
import { layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { haptics } from '@/utils/haptics';
import { showToast } from '@/lib/toast';
import {
  mergeIngredientSearchInput,
  parseIngredientSearchInput,
} from '../lib/ingredientSearch';
import { IngredientMatchCard } from '@/components/IngredientMatchCard';
import AddIngredientsModal from '@/components/AddIngredientsModal';
import { api } from '@/lib/api';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { useAddFromRecipe } from '@/hooks/useGrocery';
import { appRoutes } from '@/lib/routes';
import { usePantrySnapshot } from '@/hooks/usePantry';
import { pantrySearchNames } from '@/lib/pantry';
import type { Ingredient, IngredientMatchResult, Recipe } from '@/types/recipe';

const PANTRY_STARTERS = ['chicken', 'rice', 'eggs', 'tomatoes'];
const MAX_SEARCH_INGREDIENTS = 50;

/** Older recipes only have the flat list, which is also what the API matched them by. */
const recipeIngredients = ({ extracted }: Recipe) => {
  const parts = (extracted.components ?? []).flatMap(part => part.ingredients ?? []);
  return parts.length > 0 ? parts : extracted.ingredients ?? [];
};

export default function IngredientSearchScreen() {
  const generation = useRecipeOwnerGeneration();
  return <IngredientSearchScreenContent key={generation} />;
}

function IngredientSearchScreenContent() {
  const router = useRouter();
  const [showChat, setShowChat] = useState(false), [hasOpenedChat, setHasOpenedChat] = useState(false);
  const colors = useColors();
  const { fontScale, width } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const { isSignedIn } = useAuth();

  const [inputText, setInputText] = useState('');
  const [searchIngredients, setSearchIngredients] = useState<string[]>([]);
  const [useSavedPantry, setUseSavedPantry] = useState(true);
  const [showEditor, setShowEditor] = useState(false);
  const [includeSaved, setIncludeSaved] = useState(true);
  const [includePublic, setIncludePublic] = useState(true);
  const [pendingGroceryRecipeId, setPendingGroceryRecipeId] = useState<string | null>(null);
  const [addedGroceryRecipeIds, setAddedGroceryRecipeIds] = useState<Set<string>>(new Set());
  // The recipe's own picker, with what's missing ticked, so amounts and estimates come along.
  const [picking, setPicking] = useState<{ recipe: Recipe; missing: readonly string[] } | null>(null);
  const addFromRecipeMutation = useAddFromRecipe();
  const pantry = usePantrySnapshot('active', Boolean(isSignedIn));
  useFocusEffect(useCallback(() => { if (isSignedIn) void pantry.refetch(); }, [isSignedIn, pantry.refetch]));
  const today = new Date();
  const todayString = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const pantryNames = useMemo(() => pantrySearchNames(pantry.data?.items ?? [], todayString), [pantry.data?.items, todayString]);
  const queryIngredients = useMemo(() => [...new Set([
    ...searchIngredients,
    ...(useSavedPantry && isSignedIn ? pantryNames : []),
  ])].slice(0, MAX_SEARCH_INGREDIENTS), [searchIngredients, useSavedPantry, isSignedIn, pantryNames]);
  useEffect(() => {
    if ((!isSignedIn || (pantry.isFetched && pantryNames.length === 0)) && searchIngredients.length === 0) setShowEditor(true);
  }, [isSignedIn, pantry.isFetched, pantryNames.length, searchIngredients.length]);

  // Search query
  const { data, isLoading, isFetching, isError, refetch } = useSearchByIngredients(
    queryIngredients,
    Boolean(isSignedIn) && includeSaved,
    includePublic,
    queryIngredients.length > 0
  );
  
  const handleSearch = useCallback(() => {
    if (!inputText.trim()) return;

    const ingredients = mergeIngredientSearchInput(searchIngredients, inputText);

    if (ingredients.length > MAX_SEARCH_INGREDIENTS) {
      Alert.alert(
        'Too many ingredients',
        `Search up to ${MAX_SEARCH_INGREDIENTS} ingredients at a time for the clearest matches.`,
      );
      return;
    }
    
    if (ingredients.length > 0) {
      haptics.light();
      setSearchIngredients(ingredients);
      setInputText('');
      setShowEditor(false);
      Keyboard.dismiss();
    }
  }, [inputText, searchIngredients]);
  
  const handleRemoveIngredient = useCallback((ingredient: string) => {
    haptics.light();
    setSearchIngredients(searchIngredients.filter(i => i !== ingredient));
  }, [searchIngredients]);
  
  const handleClear = useCallback(() => {
    haptics.light();
    setInputText('');
    setSearchIngredients([]);
  }, []);

  const handleStarterPress = useCallback((ingredient: string) => {
    haptics.light();
    const ingredients = mergeIngredientSearchInput(
      parseIngredientSearchInput(inputText),
      ingredient,
    );
    setInputText(ingredients.join(', '));
  }, [inputText]);

  // A second tap can land before the first has disabled the buttons, and a slow answer after this screen has closed.
  const opening = useRef(false), adding = useRef(false), closed = useRef(false);
  useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);

  const handleAddMissing = useCallback(async (result: IngredientMatchResult) => {
    if (opening.current) return;
    opening.current = true;
    setPendingGroceryRecipeId(result.recipe.id);
    try {
      setPicking({ recipe: await api.getRecipe(result.recipe.id), missing: result.missing_ingredients });
    } catch (error) {
      if (closed.current || error instanceof CaptureAccountChangedError) return;
      Alert.alert('Couldn’t open the ingredients', 'Check your connection and try again. Your grocery list was not changed.');
    } finally {
      opening.current = false;
      setPendingGroceryRecipeId(null);
    }
  }, []);

  const handleConfirmMissing = (ingredients: Ingredient[]) => {
    if (!picking || adding.current) return;
    adding.current = true;
    const { recipe } = picking;
    addFromRecipeMutation.mutate({ recipeId: recipe.id, recipeTitle: recipe.extracted.title, ingredients }, {
      onSettled: () => { adding.current = false; },
      onSuccess: () => {
        haptics.success();
        setPicking(current => current?.recipe.id === recipe.id ? null : current);
        setAddedGroceryRecipeIds((current) => new Set(current).add(recipe.id));
        showToast({
          message: `${ingredients.length} ingredient${ingredients.length === 1 ? '' : 's'} added to your grocery list`,
          tone: 'success',
          actionLabel: 'View list',
          onAction: () => router.push(appRoutes.grocery),
        });
      },
      onError: error => { if (!(error instanceof CaptureAccountChangedError)) Alert.alert('Couldn’t add ingredients', 'Your grocery list was not changed. Please try again.'); },
    });
  };

  const renderResult = useCallback(({ item }: { item: IngredientMatchResult }) => (
    <IngredientMatchCard
      result={item}
      onOpen={() => {
        haptics.light();
        router.push(appRoutes.recipe(item.recipe.id));
      }}
      onAddMissing={isSignedIn ? () => handleAddMissing(item) : undefined}
      isAdding={pendingGroceryRecipeId === item.recipe.id}
      isAdded={addedGroceryRecipeIds.has(item.recipe.id)}
      isGroceryActionDisabled={pendingGroceryRecipeId !== null || addFromRecipeMutation.isPending}
    />
  ), [
    addFromRecipeMutation.isPending,
    addedGroceryRecipeIds,
    handleAddMissing,
    isSignedIn,
    pendingGroceryRecipeId,
    router,
  ]);
  
  const ListEmpty = useCallback(() => {
    if (isError) {
      return (
        <View style={styles.emptyContainer}>
          <Ionicons name="cloud-offline-outline" size={64} color={colors.textMuted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Couldn’t search recipes</Text>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>Your ingredients are still here. Check your connection and try again.</Text>
          <TouchableOpacity
            style={[styles.retryButton, { backgroundColor: colors.tint }]}
            onPress={() => void refetch()}
            accessibilityRole="button"
            accessibilityLabel="Retry ingredient search"
          >
            <Ionicons name="refresh-outline" size={18} color={colors.onTint} />
            <Text style={[styles.retryButtonText, { color: colors.onTint }]}>Try again</Text>
          </TouchableOpacity>
        </View>
      );
    }

    if (isLoading || isFetching) {
      return (
        <View style={styles.emptyContainer}>
          <ActivityIndicator size="large" color={colors.actionText} />
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            Searching recipes...
          </Text>
        </View>
      );
    }

    if (queryIngredients.length === 0) {
      return (
        <EmptyState drawing="make" tight={showEditor} body={`${showEditor ? '' : 'Add what you have. '}We’ll show what’s ready to cook and what needs a few extras.`} />
      );
    }
    
    return (
      <View style={styles.emptyContainer}>
        <Ionicons name="sad-outline" size={64} color={colors.textMuted} />
        <Text style={[styles.emptyTitle, { color: colors.text }]}>
          No matching recipes
        </Text>
        <Text style={[styles.emptyText, { color: colors.textMuted }]}>
          Try different ingredients or add more recipes to your collection.
        </Text>
      </View>
    );
  }, [isError, isLoading, isFetching, queryIngredients.length, showEditor, colors, refetch]);

  // Kept inside FlatList's header so the whole page scrolls as one even at largest text sizes.
  const listHeader = (
    <RNView style={styles.headerContent}>
      {isSignedIn && <RNView style={[styles.pantrySource, { backgroundColor: colors.card, borderColor: colors.cardBorder }]}>
        <RNView style={[styles.pantrySourceText, largeText && styles.pantrySourceTextStacked]}>
          <RNView style={styles.pantryHeadingRow}>
            <Ionicons name="basket-outline" size={20} color={colors.actionText} />
            <RNView style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.pantrySourceTitle, { color: colors.text }]}>My pantry</Text>
              {/* When it couldn't load, the line below says so. Nothing here may call it empty, or count what may have changed. */}
              {(pantry.isLoading || (pantry.data && !pantry.isError)) && <Text style={{ color: colors.textSecondary, fontSize: fontSize.sm }}>
                {pantry.isLoading ? 'Loading what you have…'
                  : !pantry.data?.items.length ? 'Your pantry is empty'
                  : pantryNames.length === 0 ? 'Everything in it is used up or past its date'
                  : `${pantryNames.length} usable item${pantryNames.length === 1 ? '' : 's'} · ${pantry.data.scope === 'household' ? 'household' : 'personal'}`}
              </Text>}
            </RNView>
          </RNView>
          <TouchableOpacity accessibilityRole="button" onPress={() => router.push(appRoutes.pantry)} style={[styles.sourceAction, largeText && styles.sourceActionStacked]} accessibilityLabel="Manage pantry">
            <Text style={{ color: colors.actionText, fontWeight: fontWeight.semibold }}>Manage</Text>
          </TouchableOpacity>
        </RNView>
        {pantryNames.length > 0 && <TouchableOpacity onPress={() => { if (useSavedPantry && !searchIngredients.length) setShowEditor(true); setUseSavedPantry(!useSavedPantry); }} style={styles.usePantryRow} accessibilityRole="checkbox" accessibilityLabel="Use pantry ingredients in recipe search" accessibilityState={{ checked: useSavedPantry }}>
          <Ionicons name={useSavedPantry ? 'checkbox' : 'square-outline'} size={21} color={colors.actionText} />
          <Text style={{ color: colors.text, flexShrink: 1 }}>Search with pantry items</Text>
        </TouchableOpacity>}
        {pantry.isError && <Text style={{ color: colors.warning }}>{pantryNames.length > 0 ? 'Couldn’t check your pantry just now. This uses what was there last time.' : 'Pantry couldn’t load. You can still search manually.'}</Text>}
        {pantryNames.length > MAX_SEARCH_INGREDIENTS && <Text style={{ color: colors.warning }}>Search uses the first {MAX_SEARCH_INGREDIENTS} items. Narrow your pantry list for different matches.</Text>}
      </RNView>}
      {!showEditor && <TouchableOpacity onPress={() => setShowEditor(true)} style={[styles.compactEditor, { borderColor: colors.cardBorder, backgroundColor: colors.card }]} accessibilityRole="button" accessibilityLabel="Add or change search ingredients">
        <Ionicons name="add-circle-outline" size={21} color={colors.actionText} />
        <Text fitWidth={width - 130} style={{ color: colors.text, flex: 1, fontWeight: fontWeight.semibold }}>{searchIngredients.length ? `${searchIngredients.length} extra ingredient${searchIngredients.length === 1 ? '' : 's'} added` : 'Add extra ingredients'}</Text>
        <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
      </TouchableOpacity>}
      {showEditor && <>
      <View style={[styles.searchCard, { backgroundColor: colors.card, borderColor: colors.cardBorder }]}>
        <RNView style={styles.searchHeading}>
          {/* At large text the words need this room more than the picture does. */}
          {!largeText && <RNView style={[styles.searchIcon, { backgroundColor: colors.tint + '16' }]}>
            <Ionicons name="nutrition-outline" size={22} color={colors.actionText} />
          </RNView>}
          <RNView style={styles.searchHeadingText}>
            <Text style={[styles.searchHint, { color: colors.text }]}>Add what you have, a few at a time or as a pasted list.</Text>
          </RNView>
          <TouchableOpacity accessibilityRole="button" onPress={() => setShowEditor(false)} style={styles.sourceAction} accessibilityLabel="Collapse ingredient editor"><Ionicons name="chevron-up" size={20} color={colors.textMuted} /></TouchableOpacity>
        </RNView>

        <RNView style={[styles.inputContainer, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}>
          <TextInput
            style={[styles.input, { color: colors.text }]}
            placeholder={'chicken, rice, garlic\nor paste one ingredient per line'}
            placeholderTextColor={colors.textMuted}
            value={inputText}
            onChangeText={setInputText}
            onSubmitEditing={handleSearch}
            multiline
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={1000}
            accessibilityLabel="Ingredients you have"
          />
          {inputText.length > 0 && (
            <TouchableOpacity
              onPress={() => setInputText('')}
              style={styles.clearInputButton}
              accessibilityRole="button"
              accessibilityLabel="Clear ingredient input"
            >
              <Ionicons name="close-circle" size={20} color={colors.textMuted} />
            </TouchableOpacity>
          )}
        </RNView>

        {searchIngredients.length === 0 && (
          <RNView style={styles.startersRow}>
            <Text style={[styles.startersLabel, { color: colors.textMuted }]}>Quick add</Text>
            {PANTRY_STARTERS.map((ingredient) => (
              <Chip
                key={ingredient}
                label={ingredient}
                icon="add"
                onPress={() => handleStarterPress(ingredient)}
                accessibilityLabel={`Add ${ingredient} to ingredient search`}
              />
            ))}
          </RNView>
        )}

        <TouchableOpacity
          style={[
            styles.searchButton,
            { backgroundColor: inputText.trim() ? colors.tint : colors.border },
          ]}
          onPress={handleSearch}
          disabled={!inputText.trim()}
          accessibilityRole="button"
          accessibilityLabel={searchIngredients.length > 0 ? 'Add ingredients and update results' : 'Find recipes with these ingredients'}
        >
          <Ionicons name="search" size={18} color={inputText.trim() ? colors.onTint : colors.textMuted} />
          <Text style={[styles.searchButtonText, { color: inputText.trim() ? colors.onTint : colors.textMuted }]}>
            {searchIngredients.length > 0 ? 'Add & update results' : 'Find recipes'}
          </Text>
        </TouchableOpacity>
      </View>
      
      {/* Active ingredient chips */}
      {queryIngredients.length > 0 && (
        <View style={styles.chipsContainer}>
          <RNView style={styles.chipsScrollRow}>
            <ScrollView
              style={styles.chipsScroller}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
              keyboardShouldPersistTaps="handled"
            >
              {searchIngredients.map((ing) => (
                <TouchableOpacity
                  key={ing}
                  style={[styles.chip, { backgroundColor: colors.tint + '20', borderColor: colors.tint }]}
                  onPress={() => handleRemoveIngredient(ing)}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${ing} from ingredient search`}
                >
                  <Text style={[styles.chipText, { color: colors.actionText }]}>{ing}</Text>
                  <Ionicons name="close" size={14} color={colors.actionText} />
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity
              onPress={handleClear}
              style={styles.clearButton}
              accessibilityRole="button"
              accessibilityLabel="Clear all search ingredients"
            >
              <Text style={[styles.clearText, { color: colors.textMuted }]}>Clear all</Text>
            </TouchableOpacity>
          </RNView>
          
          <Text style={[styles.scopeLabel, { color: colors.textMuted }]}>Search in</Text>
          <View style={styles.togglesRow}>
            {isSignedIn ? (
              <TouchableOpacity
              style={[
                styles.toggleButton,
                { 
                  backgroundColor: includePublic ? colors.tint + '20' : colors.backgroundSecondary,
                  borderColor: includePublic ? colors.tint : colors.border,
                }
              ]}
              onPress={() => {
                haptics.light();
                setIncludePublic(!includePublic);
              }}
              accessibilityRole="checkbox"
              accessibilityLabel="Include Discover recipes"
              accessibilityState={{ checked: includePublic }}
              >
              <Ionicons
                name={includePublic ? "globe" : "globe-outline"}
                size={14}
                color={includePublic ? colors.actionText : colors.textMuted}
              />
              <Text style={[styles.toggleText, { color: includePublic ? colors.actionText : colors.textMuted }]}>
                Discover
              </Text>
              </TouchableOpacity>
            ) : (
              <RNView style={[styles.guestScope, { backgroundColor: colors.backgroundSecondary }]}>
                <Ionicons name="globe" size={14} color={colors.actionText} />
                <Text style={[styles.toggleText, { color: colors.textSecondary }]}>Community recipes</Text>
              </RNView>
            )}
            
            {isSignedIn && (
              <TouchableOpacity
                style={[
                  styles.toggleButton,
                  {
                    backgroundColor: includeSaved ? colors.tint + '20' : colors.backgroundSecondary,
                    borderColor: includeSaved ? colors.tint : colors.border,
                  }
                ]}
                onPress={() => {
                  haptics.light();
                setIncludeSaved(!includeSaved);
                }}
                accessibilityRole="checkbox"
                accessibilityLabel="Include saved recipes"
                accessibilityState={{ checked: includeSaved }}
              >
                <Ionicons
                  name={includeSaved ? "bookmark" : "bookmark-outline"}
                  size={14}
                  color={includeSaved ? colors.actionText : colors.textMuted}
                />
                <Text style={[styles.toggleText, { color: includeSaved ? colors.actionText : colors.textMuted }]}>
                  Saved
                </Text>
              </TouchableOpacity>
            )}
          </View>
          {isSignedIn && (
            <Text style={[styles.scopeHelp, { color: colors.textMuted }]}>
              Your own recipes are always included.
            </Text>
          )}
        </View>
      )}
      </>}
      
      {/* Results count */}
      {!isError && data && data.results.length > 0 && (
        <View style={styles.resultsHeader}>
          <Text style={[styles.resultsCount, { color: colors.text }]}>
            Best matches
          </Text>
          <Text style={[styles.resultsSummary, { color: colors.textMuted }]}>
            {data.total} recipe{data.total !== 1 ? 's' : ''} found
          </Text>
        </View>
      )}
      {queryIngredients.length > 0 && <Text style={[styles.matchNote, { color: colors.textMuted }]}>Matches compare ingredient names. Check the recipe for amounts before cooking.</Text>}
    </RNView>
  );

  return (
    <>
      <Stack.Screen
        options={{
          title: 'What can I make?',
          // Signed out there is nothing to ask; an empty button would still leave its circle on iOS 26.
          ...(isSignedIn ? headerRightOptions(() => <HeaderAskButton onPress={() => { setHasOpenedChat(true); setShowChat(true); }} />)
            : { headerRight: undefined, unstable_headerRightItems: undefined }),
        }}
      />
      {isSignedIn && hasOpenedChat && <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} />}
      
      <KeyboardAvoidingView
        style={[styles.container, { backgroundColor: colors.background }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={100}
      >
        <FlatList
          data={isError ? [] : data?.results || []}
          renderItem={renderResult}
          keyExtractor={(item) => item.recipe.id}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={ListEmpty}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.listContent,
            { paddingTop: layout.underHeader, paddingBottom: insets.bottom + spacing.xl + pillRoom }
          ]}
          showsVerticalScrollIndicator={false}
        />
      </KeyboardAvoidingView>
      {picking && (
        <AddIngredientsModal
          visible
          onClose={() => setPicking(null)}
          onConfirm={handleConfirmMissing}
          ingredients={recipeIngredients(picking.recipe)}
          ticked={picking.missing}
          recipeTitle={picking.recipe.extracted.title}
          isLoading={addFromRecipeMutation.isPending}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  headerContent: {
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  pantrySource: {
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  pantrySourceText: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pantrySourceTextStacked: { flexDirection: 'column', alignItems: 'flex-start' },
  pantryHeadingRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pantrySourceTitle: { fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  sourceAction: { minWidth: 52, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  sourceActionStacked: { alignItems: 'flex-start', alignSelf: 'flex-start' },
  usePantryRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  compactEditor: {
    borderWidth: 1,
    borderRadius: radius.md,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  matchNote: { fontSize: fontSize.xs, lineHeight: 17, paddingBottom: spacing.xs },
  container: {
    flex: 1,
  },
  searchCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
  searchHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  searchIcon: {
    width: 42,
    height: 42,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchHeadingText: {
    flex: 1,
    minWidth: 0,
  },
  searchHint: {
    fontSize: fontSize.md,
    lineHeight: 21,
  },
  inputContainer: {
    minHeight: 96,
    maxHeight: 200,
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  input: {
    flex: 1,
    minHeight: 94,
    paddingVertical: spacing.md,
    fontSize: fontSize.md,
    lineHeight: 21,
  },
  clearInputButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  startersRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
  },
  startersLabel: {
    width: '100%',
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  starterChip: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
  },
  starterText: {
    fontSize: fontSize.sm,
  },
  searchButton: {
    minHeight: 48,
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.sm,
  },
  searchButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  chipsContainer: {
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  chipsScrollRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  chipsScroller: {
    flex: 1,
  },
  chipsRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    alignItems: 'center',
    paddingRight: spacing.md,
  },
  chip: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    borderWidth: 1,
    gap: 4,
  },
  chipText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  clearButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  clearText: {
    fontSize: fontSize.sm,
  },
  togglesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  toggleButton: {
    flexShrink: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    borderWidth: 1,
    gap: 4,
  },
  toggleText: {
    flexShrink: 1,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  scopeLabel: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  scopeHelp: {
    fontSize: fontSize.xs,
  },
  guestScope: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    borderRadius: radius.full,
    gap: 4,
  },
  resultsHeader: {
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  resultsCount: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  resultsSummary: {
    flexShrink: 1,
    textAlign: 'right',
    fontSize: fontSize.xs,
  },
  listContent: {
    paddingHorizontal: layout.margin,
    flexGrow: 1,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xxl,
  },
  emptyTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  emptyText: {
    fontSize: fontSize.md,
    textAlign: 'center',
    lineHeight: 22,
  },
  retryButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
  },
  retryButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
