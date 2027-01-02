import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { getToast, runToastAction } from '@/lib/toast';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  options: {} as Record<string, unknown>,
  fontScale: 1,
  isSignedIn: false,
  pantry: {} as Record<string, unknown>,
  groceryPending: false,
  addFromRecipeMutate: vi.fn(),
  renderItem: undefined as unknown,
  getRecipe: vi.fn(),
  alert: vi.fn(),
  refetch: vi.fn(),
  routerPush: vi.fn(),
  searchState: {
    data: undefined as { results: Array<{ recipe: { id: string } }>; total: number } | undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
  },
  useSearchByIngredients: vi.fn(),
}));

function host(name: string) {
  return (props: Record<string, unknown>) =>
    React.createElement(name, props, props.children as React.ReactNode);
}

vi.mock('@/components/RecipeChatModal', () => ({ default: 'RecipeChatModal' }));
vi.mock('@/components/chrome/HeaderButton', () => ({ HeaderAskButton: 'HeaderAskButton', headerRightOptions: (render: () => unknown) => ({ headerRight: render }) }));
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }));
vi.mock('react-native', () => ({
  ActivityIndicator: host('ActivityIndicator'),
  Alert: { alert: (...args: unknown[]) => mocks.alert(...args) },
  FlatList: ({
    data,
    renderItem,
    ListHeaderComponent,
    ListEmptyComponent,
    contentContainerStyle,
  }: {
    data: unknown[];
    renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
    ListHeaderComponent?: React.ReactNode;
    ListEmptyComponent: React.ComponentType;
    contentContainerStyle?: unknown;
  }) => {
    mocks.renderItem = renderItem;
    return React.createElement(
      'FlatList',
      { contentContainerStyle },
      ListHeaderComponent,
      data.length > 0
        ? data.map((item, index) => React.createElement(
            React.Fragment,
            { key: index },
            renderItem({ item, index }),
          ))
        : React.createElement(ListEmptyComponent),
    );
  },
  Keyboard: { dismiss: vi.fn() },
  KeyboardAvoidingView: host('KeyboardAvoidingView'),
  Platform: { OS: 'ios' },
  ScrollView: host('ScrollView'),
  StyleSheet: { create: <T,>(styles: T) => styles },
  TextInput: host('TextInput'),
  TouchableOpacity: host('TouchableOpacity'),
  useWindowDimensions: () => ({ width: 390, fontScale: mocks.fontScale }),
  View: host('NativeView'),
}));

vi.mock('expo-router', () => {
  const Stack = () => null;
  Stack.Screen = ({ options }: any) => { mocks.options = options; return null; };
  const router = { push: mocks.routerPush };
  return { Stack, useRouter: () => router, useFocusEffect: vi.fn() };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Ionicons') }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: mocks.isSignedIn }) }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),
  Chip: host('Chip'),
  Text: host('ThemedText'),
  View: host('ThemedView'),
  useColors: () => ({
    background: '#fff',
    backgroundSecondary: '#eee',
    border: '#ddd',
    card: '#fff',
    cardBorder: '#ddd',
    success: '#080',
    warning: '#b70',
    text: '#111',
    textMuted: '#666',
    textSecondary: '#444',
    tint: '#147a5b',
  }),
}));
vi.mock('@/components/IngredientMatchCard', () => ({
  IngredientMatchCard: host('IngredientMatchCard'),
}));
vi.mock('@/components/AddIngredientsModal', () => ({ default: 'AddIngredientsModal' }));
vi.mock('@/lib/api', () => ({ api: { getRecipe: (id: string) => mocks.getRecipe(id) } }));
vi.mock('@/hooks/useRecipes', () => ({
  useSearchByIngredients: (...args: unknown[]) => mocks.useSearchByIngredients(...args),
}));
vi.mock('@/hooks/useGrocery', () => ({
  useAddFromRecipe: () => ({
    isPending: mocks.groceryPending,
    mutate: mocks.addFromRecipeMutate,
  }),
}));
vi.mock('@/hooks/usePantry', () => ({
  usePantrySnapshot: () => ({
    data: { scope: 'personal', items: [] },
    isFetched: true,
    isLoading: false,
    isError: false,
    refetch: mocks.refetch,
    ...mocks.pantry,
  }),
}));
vi.mock('@/constants/Colors', () => ({
  layout: { margin: 16, gridGap: 16, section: 32, underHeader: 16 },
  fontSize: { xs: 10, sm: 12, md: 14, lg: 18 },
  fontWeight: { medium: '500', semibold: '600' },
  radius: { md: 8, lg: 12, full: 999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/utils/haptics', () => ({
  haptics: { light: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/routes', () => ({
  appRoutes: {
    grocery: '/(tabs)/grocery',
    pantry: '/pantry',
    recipe: (id: string) => ({ pathname: '/recipe/[id]', params: { id } }),
  },
}));

import IngredientSearchScreen from '../app/ingredient-search';

function textNodes(renderer: ReturnType<typeof createRoot>, value: string) {
  return renderer.container.queryAll(
    (instance) => instance.type === 'ThemedText' && instance.props.children === value,
  );
}

describe('IngredientSearchScreen', () => {
  beforeEach(() => {
    mocks.fontScale = 1;
    mocks.isSignedIn = false;
    mocks.pantry = {};
    mocks.groceryPending = false;
    mocks.addFromRecipeMutate.mockReset();
    mocks.alert.mockReset();
    mocks.refetch.mockReset();
    mocks.routerPush.mockReset();
    mocks.searchState.data = undefined;
    mocks.searchState.isLoading = false;
    mocks.searchState.isFetching = false;
    mocks.searchState.isError = false;
    mocks.useSearchByIngredients.mockReset();
    mocks.useSearchByIngredients.mockImplementation(() => ({
      ...mocks.searchState,
      refetch: mocks.refetch,
    }));
  });

  it('keeps a guest pantry search active through a retryable error', async () => {
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      expect(textNodes(renderer, 'Saved')).toHaveLength(0);

      const input = renderer.container.queryAll(
        (instance) => instance.type === 'TextInput',
      )[0];
      await act(async () => input.props.onChangeText('Chicken, rice'));
      const searchButton = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Find recipes with these ingredients');
      await act(async () => searchButton!.props.onPress());

      expect(mocks.useSearchByIngredients).toHaveBeenLastCalledWith(
        ['chicken', 'rice'],
        false,
        true,
        true,
      );
      const changeButton = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Add or change search ingredients',
      )[0];
      await act(async () => changeButton.props.onPress());
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'TextInput',
      )[0].props.value).toBe('');
      expect(textNodes(renderer, 'chicken')).toHaveLength(1);
      expect(textNodes(renderer, 'rice')).toHaveLength(1);
      expect(textNodes(renderer, 'Community recipes')).toHaveLength(1);

      mocks.searchState.isError = true;
      mocks.searchState.data = { results: [{ recipe: { id: 'stale-result' } }], total: 1 };
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });

      expect(textNodes(renderer, 'Couldn’t search recipes').length).toBeGreaterThan(0);
      const retryButton = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Retry ingredient search',
      )[0];
      await act(async () => retryButton.props.onPress());
      expect(mocks.refetch).toHaveBeenCalledOnce();
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each([false, true])('starts the first card one under-header gap below the header inside one scrolling list (signed in: %s, UI-08)', async (signedIn) => {
    mocks.isSignedIn = signedIn;
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    const flat = (style: unknown): Record<string, number> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
    try {
      await act(async () => { renderer.render(React.createElement(IngredientSearchScreen)); });
      const list = renderer.container.queryAll((node) => node.type === 'FlatList')[0];
      expect(flat(list.props.contentContainerStyle).paddingTop).toBe(16);
      // Whole page scrolls as one: the ingredient input lives inside the FlatList header.
      expect(list.queryAll((node) => node.type === 'TextInput')).toHaveLength(1);
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each([true, false])('puts Ask in the header only for someone signed in (%s)', async (signedIn) => {
    mocks.isSignedIn = signedIn;
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<IngredientSearchScreen />));
      expect(Boolean(mocks.options.headerRight)).toBe(signedIn);
      // Named even when empty, so signing out takes away the one that was there.
      expect(Object.keys(mocks.options)).toContain('headerRight');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('stacks the My Pantry card at largest text and renders Quick add items as shared Chips', async () => {
    mocks.isSignedIn = true;
    mocks.fontScale = 3;
    const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => { renderer.render(React.createElement(IngredientSearchScreen)); });
      const manageBtn = renderer.container.queryAll(n => n.props.accessibilityLabel === 'Manage pantry')[0];
      expect(flat(manageBtn.parent!.props.style).flexDirection).toBe('column');
      const quickChips = renderer.container.queryAll(n => n.type === 'Chip' && String(n.props.accessibilityLabel).startsWith('Add '));
      expect(quickChips).toHaveLength(4);
      expect(quickChips.map(c => c.props.label)).toEqual(['chicken', 'rice', 'eggs', 'tomatoes']);
    } finally {
      mocks.fontScale = 1;
      await act(async () => renderer.unmount());
    }
  });

  const salt = { id: 'a', name: 'Salt', quantity: null, date_value: null };
  it.each([
    ['an empty pantry', { data: { scope: 'household', items: [] } }, 'Your pantry is empty'],
    ['only things past their date', { data: { scope: 'household', items: [{ ...salt, date_value: '2000-01-01' }] } }, 'Everything in it is used up or past its date'],
    ['something usable', { data: { scope: 'household', items: [salt] } }, '1 usable item · household'],
    ['a pantry that didn’t load', { data: undefined, isError: true }, 'Pantry couldn’t load. You can still search manually.'],
    ['an empty one that couldn’t be checked again', { data: { scope: 'household', items: [] }, isError: true }, 'Pantry couldn’t load. You can still search manually.'],
    ['a full one that couldn’t be checked again', { data: { scope: 'household', items: [salt] }, isError: true }, 'Couldn’t check your pantry just now. This uses what was there last time.'],
    ['one that is loading', { data: undefined, isLoading: true }, 'Loading what you have…'],
  ])('says what the pantry holds, and never calls one that failed empty: %s', async (_state, pantry, words) => {
    mocks.isSignedIn = true;
    mocks.pantry = pantry;
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      expect(textNodes(renderer, words)).toHaveLength(1);
      // One line about it, and never two that disagree.
      const about = renderer.container.queryAll((node) => node.type === 'ThemedText' && typeof node.props.children === 'string'
        && /usable item|is empty|used up|couldn’t|Couldn’t|Loading/.test(node.props.children as string));
      expect(about).toHaveLength(1);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('has one heading before a search: the screen’s own name', async () => {
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      expect(mocks.options.title).toBe('What can I make?');
      expect(textNodes(renderer, 'Cook with what you have')).toHaveLength(0);
      expect(renderer.container.queryAll((node) => node.type === 'EmptyState')[0].props.title).toBeUndefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('includes saved recipes in signed-in searches', async () => {
    mocks.isSignedIn = true;
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      const input = renderer.container.queryAll(
        (instance) => instance.type === 'TextInput',
      )[0];
      await act(async () => input.props.onChangeText('Chicken'));
      const searchButton = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Find recipes with these ingredients');
      await act(async () => searchButton!.props.onPress());

      const changeButton = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Add or change search ingredients',
      )[0];
      await act(async () => changeButton.props.onPress());

      expect(textNodes(renderer, 'Saved').length).toBeGreaterThan(0);
      expect(mocks.useSearchByIngredients).toHaveBeenLastCalledWith(
        ['chicken'],
        true,
        true,
        true,
      );
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('keeps oversized pantry searches out of the request', async () => {
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      const input = renderer.container.queryAll(
        (instance) => instance.type === 'TextInput',
      )[0];
      await act(async () => input.props.onChangeText(
        Array.from({ length: 51 }, (_, index) => `ingredient ${index}`).join(','),
      ));
      const searchButton = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Find recipes with these ingredients');
      await act(async () => searchButton!.props.onPress());

      expect(mocks.alert).toHaveBeenCalledWith(
        'Too many ingredients',
        'Search up to 50 ingredients at a time for the clearest matches.',
      );
      expect(mocks.useSearchByIngredients).toHaveBeenLastCalledWith([], false, true, false);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('accepts exactly 50 pantry ingredients', async () => {
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    const ingredients = Array.from({ length: 50 }, (_, index) => `ingredient ${index}`);

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      const input = renderer.container.queryAll(
        (instance) => instance.type === 'TextInput',
      )[0];
      await act(async () => input.props.onChangeText(ingredients.join(',')));
      const searchButton = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Find recipes with these ingredients');
      await act(async () => searchButton!.props.onPress());

      expect(mocks.alert).not.toHaveBeenCalled();
      expect(mocks.useSearchByIngredients).toHaveBeenLastCalledWith(
        ingredients,
        false,
        true,
        true,
      );
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('opens a match’s ingredients with the missing ones ticked, then links to the grocery list', async () => {
    mocks.isSignedIn = true;
    mocks.searchState.data = {
      total: 1,
      results: [{
        recipe: { id: 'recipe-1', title: 'Chicken Kelaguen' },
        matched_ingredients: ['chicken'],
        missing_ingredients: ['lemon', 'green onions'],
        match_count: 1,
        total_ingredients: 3,
        match_percentage: 33.3,
      } as never],
    };
    const ingredients = [{ name: 'Chicken', quantity: '1', unit: 'lb' }, { name: 'Lemon', quantity: '2', unit: null }, { name: 'Green onions', quantity: '3', unit: null }];
    mocks.getRecipe.mockResolvedValue({ id: 'recipe-1', extracted: { title: 'Chicken Kelaguen', components: [{ name: 'Main', ingredients }] } });
    mocks.addFromRecipeMutate.mockImplementation((_variables: unknown, callbacks: { onSuccess: () => void }) => { void Promise.resolve().then(callbacks.onSuccess); });
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      const matchCard = renderer.container.queryAll(
        (instance) => instance.type === 'IngredientMatchCard',
      )[0];
      await act(async () => matchCard.props.onAddMissing());

      // Nothing is added until the amounts have been seen.
      expect(mocks.addFromRecipeMutate).not.toHaveBeenCalled();
      const picker = () => renderer.container.queryAll((instance) => instance.type === 'AddIngredientsModal');
      expect(picker()[0].props).toMatchObject({ ingredients, ticked: ['lemon', 'green onions'], recipeTitle: 'Chicken Kelaguen' });
      await act(async () => { const { onConfirm } = picker()[0].props; onConfirm(ingredients.slice(1)); onConfirm(ingredients.slice(1)); });
      expect(mocks.addFromRecipeMutate).toHaveBeenCalledOnce();
      expect(mocks.addFromRecipeMutate).toHaveBeenCalledWith({
        recipeId: 'recipe-1', recipeTitle: 'Chicken Kelaguen', ingredients: ingredients.slice(1),
      }, expect.any(Object));
      expect(picker()).toHaveLength(0);
      // Success confirms with a toast, not a blocking alert.
      expect(mocks.alert).not.toHaveBeenCalled();
      const toast = getToast();
      expect(toast).toMatchObject({
        message: '2 ingredients added to your grocery list',
        tone: 'success',
        actionLabel: 'View list',
      });
      await act(async () => runToastAction(toast!.id));
      expect(mocks.routerPush).toHaveBeenCalledWith('/(tabs)/grocery');
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('says so when a match’s ingredients can’t be opened', async () => {
    mocks.isSignedIn = true;
    mocks.searchState.data = { total: 1, results: [{ recipe: { id: 'recipe-1' }, missing_ingredients: ['lemon'] } as never] };
    mocks.getRecipe.mockRejectedValue(new Error('offline'));
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      await act(async () => renderer.container.queryAll((instance) => instance.type === 'IngredientMatchCard')[0].props.onAddMissing());
      expect(mocks.alert).toHaveBeenCalledWith('Couldn’t open the ingredients', expect.any(String));
      expect(renderer.container.queryAll((instance) => instance.type === 'AddIngredientsModal')).toHaveLength(0);
      expect(renderer.container.queryAll((instance) => instance.type === 'IngredientMatchCard')[0].props.isGroceryActionDisabled).toBe(false);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('disables every result grocery action while one addition is pending', async () => {
    mocks.isSignedIn = true;
    mocks.groceryPending = true;
    mocks.searchState.data = {
      total: 2,
      results: [
        { recipe: { id: 'recipe-1' } },
        { recipe: { id: 'recipe-2' } },
      ] as never,
    };
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(IngredientSearchScreen));
      });
      const matchCards = renderer.container.queryAll(
        (instance) => instance.type === 'IngredientMatchCard',
      );

      expect(matchCards).toHaveLength(2);
      expect(matchCards.every(
        (card) => card.props.isGroceryActionDisabled === true,
      )).toBe(true);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  const offline = { recipe: { id: 'recipe-1' }, missing_ingredients: ['lemon'] } as never;
  const card = (renderer: ReturnType<typeof createRoot>) => renderer.container.queryAll((instance) => instance.type === 'IngredientMatchCard')[0];

  it('locks the result while an addition that starts later is pending', async () => {
    mocks.isSignedIn = true;
    mocks.searchState.data = { total: 1, results: [offline] };
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      const before = mocks.renderItem;
      mocks.groceryPending = true;
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      expect(card(renderer).props.isGroceryActionDisabled).toBe(true);
      // A list only redraws its rows when it's handed a new way to draw them.
      expect(mocks.renderItem).not.toBe(before);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('opens a match once when tapped twice', async () => {
    mocks.isSignedIn = true;
    mocks.searchState.data = { total: 1, results: [offline] };
    mocks.getRecipe.mockReset().mockResolvedValue({ id: 'recipe-1', extracted: { title: 'Kelaguen', components: [] } });
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    try {
      await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
      const { onAddMissing } = card(renderer).props;
      await act(async () => { onAddMissing(); onAddMissing(); });
      expect(mocks.getRecipe).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each(['the account changed', 'the screen closed'])('says nothing about a recipe that couldn’t be opened after %s', async (why) => {
    mocks.isSignedIn = true;
    mocks.searchState.data = { total: 1, results: [offline] };
    let fail = (_error: Error) => {};
    mocks.getRecipe.mockReset().mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const renderer = createRoot({ textComponentTypes: ['ThemedText'] });
    await act(async () => renderer.render(React.createElement(IngredientSearchScreen)));
    await act(async () => { card(renderer).props.onAddMissing(); });
    if (why === 'the screen closed') await act(async () => renderer.unmount());
    await act(async () => fail(why === 'the screen closed' ? new Error('offline') : new CaptureAccountChangedError()));
    expect(mocks.alert).not.toHaveBeenCalled();
    if (why !== 'the screen closed') await act(async () => renderer.unmount());
  });
});
