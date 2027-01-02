vi.mock('@/components/chrome/SearchField', () => ({ SearchLauncher: 'SearchLauncher', SearchRow: ({ children }: any) => <>{children}</>, SearchField: 'SearchField', FilterButton: ({ onPress, count }: any) => React.createElement('button', { accessibilityLabel: 'Filter recipes', onPress, count }) }));
vi.mock('@/components/chrome/Chips', () => ({ ChipRow: ({ children, wrap, accessibilityLabel }: any) => React.createElement('ChipRow', { wrap, accessibilityLabel }, children), Chip: ({ label, accessibilityLabel, onPress, selected }: any) => React.createElement('button', { accessibilityLabel: accessibilityLabel ?? label, onPress, accessibilityState: selected === undefined ? undefined : { selected } }) }));
vi.mock('@/components/RecipeBrowseHeader', () => ({ RecipeBrowseHeader: ({ actions }: any) => <>{actions.map((action: any) => React.createElement('button', { key: action.title, accessibilityLabel: action.title, onPress: action.onPress }))}</>, showBrowseMenu: vi.fn() }));
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  signedIn: true, searching: false, focused: true, feedEnabled: false, loading: true,
  push: vi.fn(), setParams: vi.fn(), params: {} as { tag?: string },
  save: vi.fn(), unsave: vi.fn(),
  searchArgs: [] as unknown[],
  recipes: [] as unknown[],
  availableMealTypes: ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'] as string[] | undefined,
}));

vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => mocks.focused }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => 1 }));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
    Alert: { alert: vi.fn() },
    FlatList: (props: any) => ReactModule.createElement('FlatList', props, props.ListHeaderComponent),
    Keyboard: { dismiss: vi.fn() },
    Modal: host('Modal'),
    Platform: { OS: 'ios' },
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    ScrollView: host('ScrollView'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    TouchableOpacity: host('TouchableOpacity'),
    View: host('NativeView'),
  };
});
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push, setParams: mocks.setParams }), useLocalSearchParams: () => mocks.params }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: mocks.signedIn ? 'user-1' : null, isSignedIn: mocks.signedIn }) }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    PINNED_TEXT_SCALE: 1.6,
    Chip: host('Chip'),
    Input: host('Input'),
    Text: host('ThemedText'),
    View: host('ThemedView'),
    useColors: () => ({
      background: '#fff',
      backgroundSecondary: '#f7f2e8',
      border: '#ddd',
      card: '#fff',
      text: '#111',
      textMuted: '#666',
      textSecondary: '#555',
      tint: '#155c52',
      warning: '#f90',
    }),
  };
});
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32, underHeader: 16 },
  fontFamily: { displaySemibold: 'Fraunces', medium: 'DMSans', regular: 'DMSans' },
  fontSize: { xs: 11, sm: 13, md: 15, lg: 18, xl: 20, xxl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { sm: 4, md: 14, lg: 20, xl: 28, full: 9999 },
  shadows: { sm: {}, md: {}, lg: {} },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/components/SignInBanner', () => ({ SignInBanner: () => null }));
vi.mock('@/components/AllContributorsModal', () => ({ default: (props: any) => React.createElement('AllContributorsModal', props) }));
vi.mock('@/components/Skeleton', () => ({ SkeletonRecipeList: () => null }));
vi.mock('@/components/Animated', () => ({ AnimatedListItem: () => null, ScalePressable: 'TouchableOpacity', useInitialListEntrance: () => () => false }));
vi.mock('@/components/RecipeThumbnail', () => ({ RecipeThumbnail: () => null }));
vi.mock('@/components/RecipeGridCardFrame', () => ({ RecipeGridCardFrame: () => null, RECIPE_GRID_GAP: 8 }));
vi.mock('react-native-reanimated', () => ({
  default: { View: () => null },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withSequence: vi.fn(),
  withSpring: vi.fn(),
}));
vi.mock('@/utils/haptics', () => ({ haptics: { light: vi.fn(), medium: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/api', () => ({ api: { getRandomRecipe: vi.fn() } }));
vi.mock('@/lib/recipeSource', () => ({ getRecipeSourcePresentation: () => ({ label: 'Website', icon: 'globe-outline' }) }));
vi.mock('@/hooks/usePullToRefresh', () => ({
  usePullToRefresh: () => ({ isPullRefreshing: false, onPullRefresh: vi.fn() }),
}));
vi.mock('@/hooks/useViewPreference', async () => {
  const ReactModule = await import('react');
  return {
    useViewPreference: () => {
      const [viewMode, setViewMode] = ReactModule.useState<'grid' | 'list'>('grid');
      return {
        viewMode,
        isGrid: viewMode === 'grid',
        toggleViewMode: () => setViewMode((mode) => (mode === 'grid' ? 'list' : 'grid')),
      };
    },
  };
});
vi.mock('@/hooks/useRecipes', () => {
  const page = {
    get recipes() { return mocks.recipes; },
    total: 0,
    get isLoading() { return mocks.loading; },
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isError: false,
  };
  return {
    useCurrentUserIdentity: () => ({ data: { id: 'app-user-1' } }),
    useDiscoverRecipes: (_source: unknown, enabled: boolean) => { mocks.feedEnabled = enabled; return page; },
    useSearchPublicRecipes: (args: unknown) => {
      mocks.searchArgs.push(args);
      return { ...page, isLoading: false, isFetching: mocks.searching, isSuccess: true };
    },
    usePublicRecipeCount: () => ({ data: { count: 12 } }),
    useIsRecipeSaved: () => ({ data: false }),
    useSaveRecipe: () => ({ mutate: mocks.save }),
    useUnsaveRecipe: () => ({ mutate: mocks.unsave }),
    usePopularTags: () => ({ data: [] }),
    useAvailableMealTypes: () => ({ data: mocks.availableMealTypes, isLoading: false }),
    useTopContributors: () => ({ data: [{ user_id: 'maria', contributor_id: 'maria', display_name: 'Maria', recipe_count: 1 }] }),
    filterRecipesLocally: () => [],
  };
});

import { guestRecipeIntent } from '../lib/guestRecipeIntent';
import DiscoverRoute, { SaveButton } from '../app/(tabs)/discover';
import { DiscoverScreen } from '../app/(tabs)/discover';
import FilterBottomSheet from '../components/FilterBottomSheet';
import { api } from '@/lib/api';
import { Alert } from 'react-native';

function textOf(node: ReactTestInstance | string | number): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node.children.map(textOf).join('');
}

function touchables(renderer: ReactTestRenderer) {
  return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType);
}

function byLabel(renderer: ReactTestRenderer, label: string) {
  return touchables(renderer).find((node) => node.props.accessibilityLabel === label);
}

function byText(renderer: ReactTestRenderer, text: string) {
  return touchables(renderer).find((node) => textOf(node) === text)!;
}


const flatStyle = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

const SOURCE_LABELS = ['All sources', 'TikTok', 'YouTube', 'Instagram', 'Website', 'Written in Håfa'];

describe('Discover accessibility', () => {
  beforeEach(() => {
    mocks.searchArgs = [];
    mocks.loading = true;
    mocks.params = {};
    mocks.availableMealTypes = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'];
    mocks.push.mockClear();
    mocks.setParams.mockClear();
    vi.mocked(Alert.alert).mockClear();
    vi.mocked(api.getRandomRecipe).mockReset();
  });

  it('offers only Surprise meal kinds that have recipes', async () => {
    mocks.availableMealTypes = ['dinner'];
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Surprise me')!.props.onPress());
      expect(byText(renderer, 'Anything! (fully random)')).toBeDefined();
      expect(byText(renderer, 'Random dinner')).toBeDefined();
      expect(byText(renderer, 'Random dessert')).toBeUndefined();
      expect(byText(renderer, 'Random breakfast')).toBeUndefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('offers every Surprise meal kind when they couldn’t be checked, from a card whose top stays put', async () => {
    mocks.availableMealTypes = undefined;
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Surprise me' }).props.onPress());
      for (const kind of ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Dessert']) expect(byText(renderer, `Random ${kind.toLowerCase()}`)).toBeDefined();
      const behind = renderer.root.findAll(node => typeof node.type === 'string' && flatStyle(node.props.style).backgroundColor === 'rgba(0,0,0,0.5)' && textOf(node).startsWith('Surprise me'))[0];
      expect(flatStyle(behind.props.style).justifyContent).toBe('flex-start');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('opens Discover filtered by a route tag param, displays CHamoru properly, and wraps Discover chips', async () => {
    mocks.loading = false;
    mocks.params = { tag: 'chamoru' };
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverRoute />); });
    try {
      expect(mocks.searchArgs.at(-1)).toEqual(expect.objectContaining({ tags: ['chamoru'] }));
      const chipRow = renderer.root.findByProps({ accessibilityLabel: 'Discover tools' });
      expect(chipRow.props.wrap).toBe(true);
      expect(textOf(renderer.root)).toContain('CHamoru');
    } finally { mocks.params = {}; await act(async () => renderer.unmount()); }
  });

  it('renders an active contributor filter as a chip with a 44pt clear target', async () => {
    mocks.loading = false;
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Top contributors')!.props.onPress());
      const contributors = renderer.root.findByType('AllContributorsModal' as any);
      await act(async () => contributors.props.onSelectContributor({ contributor_id: 'maria', display_name: 'Maria' }));
      const clearContributor = byLabel(renderer, 'Remove Maria filter')!;
      expect(clearContributor).toBeDefined();
      expect(Number(flatStyle(clearContributor.props.style).minWidth ?? 0)).toBeGreaterThanOrEqual(44);
      expect(Number(flatStyle(clearContributor.props.style).minHeight ?? 0)).toBeGreaterThanOrEqual(44);
      await act(async () => clearContributor.props.onPress());
      expect(byLabel(renderer, 'Remove Maria filter')).toBeUndefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps a single Surprise request in flight and shows progress until navigation', async () => {
    let finish!: (recipe: any) => void;
    vi.mocked(api.getRandomRecipe).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mocks.push.mockClear();
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Surprise me')!.props.onPress());
      // On Discover it starts on Discover; her own recipes are one tap away.
      const pool = (label: string) => renderer.root.findByProps({ accessibilityLabel: label });
      expect(pool('Discover').props.accessibilityState).toEqual({ selected: true });
      await act(async () => pool('From my recipes').props.onPress());
      expect(pool('From my recipes').props.accessibilityState).toEqual({ selected: true });
      const option = byText(renderer, 'Random dinner');
      await act(async () => { void option.props.onPress(); void option.props.onPress(); });
      expect(api.getRandomRecipe).toHaveBeenCalledExactlyOnceWith('dinner', undefined, 'library');
      expect(renderer.root.findAllByType('ActivityIndicator' as any).some(n => n.props.accessibilityLabel === 'Finding a recipe')).toBe(true);
      await act(async () => { finish({ id: 'random-one' }); });
      expect(mocks.push.mock.calls).toEqual([['/recipe/random-one']]);
      expect(renderer.root.findAllByType('ActivityIndicator' as any).some(n => n.props.accessibilityLabel === 'Finding a recipe')).toBe(false);
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each([true, false])('uses the default public request when browsing Discover (signed in: %s)', async (signedIn) => {
    mocks.signedIn = signedIn;
    vi.mocked(api.getRandomRecipe).mockRejectedValueOnce({ response: { status: 404 } });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Surprise me' }).props.onPress());
      if (!signedIn) {
        expect(renderer.root.findAllByProps({ accessibilityLabel: 'From my recipes' })).toHaveLength(0);
      }
      await act(async () => byText(renderer, 'Anything! (fully random)').props.onPress());
      expect(api.getRandomRecipe).toHaveBeenCalledExactlyOnceWith(undefined, undefined);
      expect(Alert.alert).toHaveBeenCalledWith('No recipes found', expect.any(String));
    } finally {
      mocks.signedIn = true;
      await act(async () => renderer.unmount());
    }
  });

  it.each([
    ['Anything! (fully random)', 'Your library is empty'],
    ['Random dinner', 'No matching recipes'],
  ])('offers a path to add a recipe on a library 404 for %s', async (option, title) => {
    vi.mocked(api.getRandomRecipe).mockRejectedValueOnce({ response: { status: 404 } });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Surprise me' }).props.onPress());
      await act(async () => renderer.root.findByProps({ accessibilityLabel: 'From my recipes' }).props.onPress());
      await act(async () => byText(renderer, option).props.onPress());
      expect(Alert.alert).toHaveBeenCalledWith(title, expect.any(String), expect.any(Array));
      expect(mocks.push).not.toHaveBeenCalled();
      vi.mocked(Alert.alert).mock.lastCall?.[2]?.find(button => button.text === 'Add a recipe')?.onPress?.();
      expect(mocks.push).toHaveBeenCalledWith('/add-recipe');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('toggles an Under 30 min chip that filters All recipes instead of repeating cards in a section', async () => {
    mocks.loading = false;
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      const chip = () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Under 30 minutes filter')!;
      expect(chip().props.accessibilityState).toEqual({ selected: false });
      await act(async () => chip().props.onPress());
      expect(chip().props.accessibilityState).toEqual({ selected: true });
      expect(mocks.searchArgs.at(-1)).toEqual(expect.objectContaining({ timeFilter: 'quick' }));
      // The chip that turned it on already says so; nothing repeats it.
      expect(byLabel(renderer, 'Clear Discover filters')).toBeUndefined();
      await act(async () => chip().props.onPress());
      expect(chip().props.accessibilityState).toEqual({ selected: false });
      expect(mocks.searchArgs.at(-1)).not.toEqual(expect.objectContaining({ timeFilter: 'quick' }));
    } finally { await act(async () => renderer.unmount()); }
  });

  it('names the list for what it holds', async () => {
    mocks.loading = false;
    mocks.recipes = [{ id: 'r1', title: 'Red Rice' }];
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      const shown = (words: string) => renderer.root.findAllByType('ThemedText' as any).filter(n => n.props.children === words && n.props.style?.fontSize === 20).length;
      expect([shown('All recipes'), shown('Under 30 min'), shown('Matching recipes')]).toEqual([1, 0, 0]);
      const chip = () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Under 30 minutes filter')!;
      await act(async () => chip().props.onPress());
      expect([shown('All recipes'), shown('Under 30 min'), shown('Matching recipes')]).toEqual([0, 1, 0]);
      // With anything else on too, the words above the list say all of it, and clear it.
      const sheet = renderer.root.findByType(FilterBottomSheet);
      await act(async () => sheet.props.onApply({ ...sheet.props.initialFilters, mealTypeFilter: 'dinner' }));
      expect([shown('All recipes'), shown('Under 30 min'), shown('Matching recipes')]).toEqual([0, 0, 1]);
      expect(textOf(byLabel(renderer, 'Clear Discover filters')!)).toContain('Under 30 min · dinner ×');
    } finally { mocks.recipes = []; await act(async () => renderer.unmount()); }
  });

  it('keeps Discover as a grid and exposes unique actions through the header menu', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      expect(renderer.root.findAllByType('Input' as any)).toHaveLength(0);
      expect(byLabel(renderer, 'Show recipes as a list')).toBeUndefined();
      const filter = renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Filter recipes')!;
      await act(async () => filter.props.onPress());
      await act(async () => byText(renderer, 'YouTube').props.onPress());
      expect(byText(renderer, 'YouTube').props.accessibilityState).toEqual({ selected: true, checked: true });
      await act(async () => byText(renderer, 'Apply (1)').props.onPress());
      expect(mocks.searchArgs.at(-1)).toEqual(expect.objectContaining({ sourceType: 'youtube' }));
      expect(renderer.root.findAllByType('button' as any).map(n => n.props.accessibilityLabel)).toEqual(['Filter recipes', 'Under 30 minutes filter', 'Surprise me', 'Top contributors', 'What can I make, search by ingredient']);
      await act(async () => renderer.root.findAllByType('button' as any).find(n => n.props.accessibilityLabel === 'Top contributors')!.props.onPress());
      const contributors = renderer.root.findByType('AllContributorsModal' as any);
      expect(contributors.props.visible).toBe(true);
      await act(async () => contributors.props.onSelectContributor({ contributor_id: 'maria', display_name: 'Maria' }));
      expect(mocks.searchArgs.at(-1)).toEqual(expect.objectContaining({ extractorId: 'maria', extractorName: 'Maria' }));
    } finally { await act(async () => renderer.unmount()); }
  });
});

describe('Discover spacing under the header (UI-08)', () => {
  it.each([true, false])('starts the search row one under-header gap below the large title (loading: %s)', async (loading) => {
    mocks.loading = loading;
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<DiscoverScreen />); });
    try {
      // Loading draws the tools in a plain view above the skeleton; loaded draws them as the list header.
      const content = loading
        ? renderer.root.findAll(node => typeof node.type === 'string' && flatStyle(node.props.style).maxWidth === 720)[0].props.style
        : renderer.root.findByType('FlatList' as any).props.contentContainerStyle;
      expect(flatStyle(content).paddingTop).toBe(16);
      if (loading) {
        // A scroll view, not a plain view, so iOS starts it below the translucent bar instead of at y=0 behind it.
        const scroll = renderer.root.findAll(node => node.type === ('ScrollView' as any) && node.props.nativeID === 'discover-loading')[0];
        expect(scroll).toBeDefined();
        expect(scroll.props.contentInsetAdjustmentBehavior).toBe('automatic');
      }
    } finally { await act(async () => renderer.unmount()); }
  });
});

describe('FilterBottomSheet accessibility', () => {
  async function renderSheet(sourceFilter: 'all' | 'tiktok' = 'all') {
    const onApply = vi.fn();
    const onClose = vi.fn();
    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <FilterBottomSheet
          visible
          onClose={onClose}
          onApply={onApply}
          initialFilters={{ sourceFilter, timeFilter: 'all', selectedTags: [] }}
        />,
      );
    });
    return { renderer: renderer!, onApply, onClose };
  }

  it('exposes every source filter as a radio with its selected state', async () => {
    const { renderer } = await renderSheet('tiktok');

    for (const label of SOURCE_LABELS) {
      const chip = byText(renderer, label);
      expect(chip.props.accessibilityRole, label).toBe('radio');
      expect(chip.props.accessibilityState, label).toEqual({ selected: label === 'TikTok', checked: label === 'TikTok' });
    }
  });

  it('moves the selected state when a different source is chosen and applies it', async () => {
    const { renderer, onApply, onClose } = await renderSheet();

    await act(async () => byText(renderer, 'Instagram').props.onPress());
    const selected = SOURCE_LABELS.filter((label) => byText(renderer, label).props.accessibilityState.selected);
    expect(selected).toEqual(['Instagram']);

    await act(async () => byText(renderer, 'Apply (1)').props.onPress());
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ sourceFilter: 'instagram' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('labels the icon-only close button and keeps the backdrop out of the accessibility tree', async () => {
    const { renderer, onClose } = await renderSheet();

    const close = byLabel(renderer, 'Close filters')!;
    expect(close.props.accessibilityRole).toBe('button');
    await act(async () => close.props.onPress());
    expect(onClose).toHaveBeenCalledOnce();

    const pressables = renderer.root.findAllByType('Pressable' as unknown as React.ComponentType);
    expect(pressables.length).toBeGreaterThan(0);
    for (const pressable of pressables) expect(pressable.props.accessible).toBe(false);
  });
});

it('shows a guest Save action and records only the recipe intent before authentication', async () => {
  mocks.signedIn = false;
  mocks.push.mockClear(); mocks.save.mockClear(); guestRecipeIntent.clear();
  let renderer!: ReactTestRenderer;
  try {
    await act(async () => { renderer = create(<SaveButton recipeId="recipe-a" title="Red rice" isOwner={false}
      colors={{ text: '#111', textMuted: '#666' } as React.ComponentProps<typeof SaveButton>['colors']} />); });
    await act(async () => renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Save Red rice')!.props.onPress());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(guestRecipeIntent.bind('session-a')).toMatchObject({ recipeId: 'recipe-a', action: 'save' });
  } finally { mocks.signedIn = true; guestRecipeIntent.clear(); await act(async () => renderer.unmount()); }
});

it('pauses the native Discover tab feed while another tab is focused', async () => {
  let renderer!: ReactTestRenderer;
  try {
    mocks.focused = false;
    await act(async () => { renderer = create(<DiscoverRoute />); });
    expect(mocks.feedEnabled).toBe(false);
    mocks.focused = true;
    await act(async () => renderer.update(<DiscoverRoute />));
    expect(mocks.feedEnabled).toBe(true);
  } finally { mocks.focused = true; await act(async () => renderer?.unmount()); }
});

it('keeps the 30-point Discover save circle in a 44-point target and preserves save state/actions', async () => {
  mocks.signedIn = true; mocks.save.mockClear(); mocks.unsave.mockClear(); mocks.push.mockClear();
  let renderer!: ReactTestRenderer;
  const colors = { text: '#111', textMuted: '#666' } as React.ComponentProps<typeof SaveButton>['colors'];
  const stopPropagation = vi.fn();
  try {
    await act(async () => { renderer = create(<SaveButton recipeId="public-a" title="Red rice" initialIsSaved={false} isOwner={false} colors={colors} />); });
    expect(renderer.root.findAllByType('NativeView' as any).some(node => node.props.style?.width === 44 && node.props.style?.height === 44)).toBe(true);
    const save = byLabel(renderer, 'Save Red rice')!;
    expect(save.props.style).toMatchObject({ width: 30, height: 30 });
    await act(async () => save.props.onPress({ stopPropagation }));
    expect(stopPropagation).toHaveBeenCalledOnce(); expect(mocks.save).toHaveBeenCalledWith('public-a'); expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => renderer.update(<SaveButton recipeId="public-a" title="Red rice" initialIsSaved isOwner={false} colors={colors} />));
    const unsave = byLabel(renderer, 'Remove Red rice from saved')!;
    expect(unsave.props.accessibilityState.selected).toBe(true);
    await act(async () => unsave.props.onPress({ stopPropagation })); expect(mocks.unsave).toHaveBeenCalledWith('public-a');
    await act(async () => renderer.update(<SaveButton recipeId="public-a" title="Red rice" initialIsSaved isOwner colors={colors} />));
    expect(touchables(renderer)).toHaveLength(0);
  } finally { await act(async () => renderer.unmount()); }
});
