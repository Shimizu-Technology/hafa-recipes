vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }));
vi.mock('@/hooks/useLibraryOffline', () => ({ useLibraryOffline: () => library.offline }));
vi.mock('@/components/chrome/Chips', () => ({ Chip: 'StatusChip' }));
vi.mock('@/components/chrome/SegmentedControl', () => ({ SegmentedControl: 'SegmentedControl' }));
vi.mock('@/components/chrome/SearchField', () => ({ SearchLauncher: 'SearchLauncher', SearchRow: 'SearchRow', SearchField: 'SearchField', FilterButton: 'FilterButton' }));
vi.mock('@/components/LibraryStatus', () => ({ LibraryStatus: 'LibraryStatus' }));
vi.mock('@/components/RecipeBrowseHeader', () => ({ RecipeBrowseHeader: ({ actions }: any) => <>{actions.map((action: any) => React.createElement('button', { key: action.title, accessibilityLabel: action.title, onPress: action.onPress }))}</>, showBrowseMenu: vi.fn() }));
import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Collection, RecipeListItem } from '@/types/recipe';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  Alert: { alert: vi.fn() },
  Dimensions: { get: () => ({ width: 390 }) },
  FlatList: (props: any) => React.createElement('FlatList', props, props.ListHeaderComponent),
  Image: 'Image',
  Keyboard: { dismiss: vi.fn() },
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  Platform: { OS: 'ios', Version: '26.0' },
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ width: 390, fontScale: library.fontScale }),
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('expo-router', () => ({
  useFocusEffect: vi.fn(),
  useRouter: () => ({ push: library.push, setParams: library.setParams }),
  Stack: { Screen: (props: any) => React.createElement('StackScreen', props, props.options?.headerRight?.()) },
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock('@clerk/expo', () => ({
  useAuth: () => ({ userId: 'viewer-1', isSignedIn: library.signedIn }),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({
  TextScaleContext: (await import('react')).createContext(1),
  Button: 'Button',
  Chip: 'Chip',
  Input: 'Input',
  Text: 'Text',
  View: 'View',
  useColors: () => colors,
}));
vi.mock('@/components/SignInBanner', () => ({ SignInBanner: 'SignInBanner' }));
vi.mock('@/components/FilterBottomSheet', () => ({ default: 'FilterBottomSheet' }));
vi.mock('@/components/CreateCollectionModal', () => ({ default: 'CreateCollectionModal' }));
vi.mock('@/components/BulkAddToCollectionModal', () => ({ default: 'BulkAddToCollectionModal' }));
vi.mock('@/components/Skeleton', () => ({
  SkeletonCollectionList: 'SkeletonCollectionList',
  SkeletonRecipeList: 'SkeletonRecipeList',
}));
vi.mock('@/components/Animated', () => ({
  AnimatedListItem: 'AnimatedListItem',
  ScalePressable: 'ScalePressable',
  useInitialListEntrance: () => () => false,
}));
const library = vi.hoisted(() => ({
  offline: { ids: new Set<string>(), failed: false, disconnected: false },
  error: null as unknown, loaded: true, push: vi.fn(), setParams: vi.fn(),
  filters: {} as Record<string, unknown>,
  search: [] as RecipeListItem[],
  cached: [] as RecipeListItem[],
  moreSearch: vi.fn(), moreSaved: vi.fn(), moreOwn: vi.fn(),
  hasMoreSearch: false,
  hasMoreOwn: true, hasMoreSaved: true,
  fetchingOwn: false, fetchingSaved: false,
  own: [] as RecipeListItem[],
  ownTotal: 0,
  savedTotal: undefined as number | undefined,
  searchTotal: undefined as number | undefined,
  signedIn: true,
  loading: false,
  fontScale: 1,
  isGrid: false,
  collections: {
    data: [] as Collection[] | undefined,
    isLoading: false, isError: false, isFetching: false, refetch: vi.fn(),
  },
  refetchRecipes: vi.fn(), refetchSaved: vi.fn(), accountFailed: false, account: undefined as { id: string } | undefined, checkAccount: vi.fn(),
}));
vi.mock('@/hooks/useRecipes', () => ({
  useCurrentUserIdentity: (enabled: boolean) => ({ data: library.account, isError: enabled && library.accountFailed, refetch: library.checkAccount }),
  useRecipes: (sourceType?: string) => ({ error: library.error, isError: Boolean(library.error), isSuccess: library.loaded, recipes: library.own, total: sourceType ? 10 : library.ownTotal, fetchNextPage: library.moreOwn, hasNextPage: library.hasMoreOwn, isFetchingNextPage: library.fetchingOwn, refetch: library.refetchRecipes, isLoading: library.loading }),
  useSavedRecipes: () => ({ isSuccess: library.loaded, recipes: library.cached, total: library.savedTotal ?? library.cached.length, fetchNextPage: library.moreSaved, hasNextPage: library.hasMoreSaved, isFetchingNextPage: library.fetchingSaved, refetch: library.refetchSaved }),
  useSearchRecipes: (filters: Record<string, unknown>) => {
    library.filters = filters;
    return { recipes: library.search, total: library.searchTotal ?? library.search.length, isSuccess: true,
      hasNextPage: library.hasMoreSearch, fetchNextPage: library.moreSearch };
  },
  useRecipeCount: (sourceType?: string) => ({ data: { count: sourceType ? 10 : library.ownTotal } }),
  usePopularTags: () => ({ data: [] }),
}));
vi.mock('@/hooks/useCollections', () => ({ useCollections: () => library.collections }));
vi.mock('@/hooks/useViewPreference', () => ({
  useViewPreference: () => ({ viewMode: library.isGrid ? 'grid' : 'list', isGrid: library.isGrid }),
}));
vi.mock('@/hooks/usePullToRefresh', () => ({ usePullToRefresh: (refresh: () => Promise<unknown>) => ({ isPullRefreshing: false, onPullRefresh: refresh }) }));
vi.mock('@/hooks/useDebouncedSearchQuery', () => ({ useDebouncedSearchQuery: (value: string) => value }));
vi.mock('@/components/chrome/motion', () => ({ PressScale: 'Pressable', useIndicatorX: () => 0 }));
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32, underHeader: 16 },
  default: { light: {}, dark: {} },
  fontFamily: { semibold: 'System' },
  fontSize: { xs: 12, sm: 14, md: 16, lg: 18, xl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { full: 999, sm: 8, md: 12, lg: 16 },
  shadows: { sm: {} },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
}));
vi.mock('@/utils/haptics', () => ({ haptics: { light: vi.fn(), medium: vi.fn() } }));
vi.mock('@/lib/recipeSource', () => ({
  getRecipeSourcePresentation: () => ({ icon: 'link-outline', label: 'Website' }),
}));
vi.mock('@/components/RecipeTrustBadge', async () => {
  const ReactModule = await import('react');
  return {
    RecipeTrustBadge: ({ reviewState }: { reviewState?: string }) => {
      const label = reviewState === 'needs_review'
        ? 'Recipe needs review'
        : reviewState === 'source_incomplete'
          ? 'Recipe needs source details'
          : null;
      return label
        ? ReactModule.createElement('RecipeTrustBadge', { accessibilityLabel: label })
        : null;
    },
  };
});

import CollectionsScreen from '../app/collections';
import { HistoryScreen, GridRecipeCard, RecipeCard } from '../app/history';

const flatStyle = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

const colors = {
  card: '#fff', cardBorder: '#ddd', error: '#b00', success: '#070', text: '#111',
  textMuted: '#666', textSecondary: '#444', tint: '#155c52', warning: '#8a5a00',
} as any;

beforeEach(() => {
  library.offline = { ids: new Set(), failed: false, disconnected: false };
  library.filters = {}; library.search = []; library.cached = []; library.hasMoreSearch = false;
  library.hasMoreOwn = true; library.hasMoreSaved = true; library.own = [];
  library.fetchingOwn = false; library.fetchingSaved = false;
  library.savedTotal = undefined;
  library.ownTotal = 0; library.searchTotal = undefined;
  library.moreSearch.mockClear(); library.moreSaved.mockClear(); library.moreOwn.mockClear();
  library.signedIn = true;
  library.loading = false;
  library.isGrid = false;
  Object.assign(library.collections, { data: [], isLoading: false, isError: false, isFetching: false });
  library.collections.refetch.mockClear(); library.refetchRecipes.mockClear(); library.refetchSaved.mockClear();
});

function recipe(
  reviewState: 'needs_review' | 'source_incomplete' | 'ready' | undefined,
): RecipeListItem {
  return {
    id: 'recipe-1',
    title: 'Chicken Kelaguen',
    source_url: 'https://example.com/recipe',
    source_type: 'website',
    thumbnail_url: null,
    extraction_quality: null,
    has_audio_transcript: false,
    tags: [],
    meal_types: [],
    servings: null,
    total_time: null,
    created_at: '2026-09-06T00:00:00Z',
    user_id: null,
    extractor_display_name: null,
    is_public: false,
    review_state: reviewState,
  };
}

async function renderCard(
  Card: typeof RecipeCard | typeof GridRecipeCard,
  reviewState: 'needs_review' | 'source_incomplete' | 'ready' | undefined,
) {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    renderer.render(React.createElement(Card, {
      recipe: recipe(reviewState),
      colors,
      onPress: vi.fn(),
      isSavedRecipe: false,
    }));
  });
  return renderer;
}

describe.each([
  ['list', RecipeCard],
  ['grid', GridRecipeCard],
] as const)('History %s recipe readiness', (_variant, Card) => {
  it.each([
    ['needs_review', 'Recipe needs review'],
    ['source_incomplete', 'Recipe needs source details'],
  ] as const)('renders %s', async (state, label) => {
    const renderer = await renderCard(Card, state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'ScalePressable' && instance.props.accessibilityLabel?.includes(state === 'needs_review' ? 'Some recipe details are uncertain' : 'Recipe needs source details'),
      )).toHaveLength(1);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each(['ready', undefined] as const)('hides a badge for %s recipes', async (state) => {
    const renderer = await renderCard(Card, state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel?.startsWith('Recipe needs'),
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});

describe('Library without a connection', () => {
  const kept = { ...recipe('ready'), id: 'kept', total_time: '35 min' };
  const other = { ...recipe('ready'), id: 'other', total_time: '35 min' };
  const open = async (check: (screen: ReturnType<typeof createRoot>, card: (item: RecipeListItem) => Promise<{ label: string; footer: string }>) => Promise<void>) => {
    const roots = [createRoot({ textComponentTypes: ['Text'] })];
    try {
      await act(async () => roots[0].render(React.createElement(HistoryScreen)));
      await check(roots[0], async (item) => {
        const row = createRoot({ textComponentTypes: ['Text'] });
        roots.push(row);
        const list = roots[0].container.queryAll(node => node.type === 'FlatList')[0];
        await act(async () => row.render(list.props.renderItem({ item, index: 0 })));
        // What is drawn on the card, apart from what VoiceOver says.
        const texts = row.container.queryAll(node => node.type === 'Text').map(node => [node.props.children].flat().join(''));
        return { label: row.container.queryAll(node => node.type === 'ScalePressable')[0].props.accessibilityLabel, footer: texts.filter(text => text !== item.title).join('|') };
      });
    } finally { for (const root of roots) await act(async () => root.unmount()); }
  };
  const menu = (screen: ReturnType<typeof createRoot>) => screen.container.queryAll(node => node.type === 'button');
  const status = (screen: ReturnType<typeof createRoot>) => screen.container.queryAll(node => node.type === 'LibraryStatus')[0].props.offline;
  beforeEach(() => { library.cached = [kept, other]; library.offline = { ids: new Set(['kept']), failed: false, disconnected: false }; library.error = null; library.push.mockReset(); });
  afterEach(() => { library.error = null; library.offline = { ids: new Set(), failed: false, disconnected: false }; });

  it('marks the recipes that still open, and only while it matters', async () => {
    await open(async (screen, card) => {
      // Where it came from is spoken and on the recipe page, not under every card.
      expect(await card(kept)).toMatchObject({ footer: '35 min' });
      expect((await card(kept)).label).not.toContain('Opens offline');
      const item = menu(screen).find(node => node.props.accessibilityLabel === 'Offline recipes · 1')!;
      await act(async () => item.props.onPress());
      expect(library.push).toHaveBeenCalledWith('/offline-recipes');
    });
    library.offline.disconnected = true;
    await open(async (_, card) => {
      expect(await card(kept)).toMatchObject({ footer: 'Opens offline', label: expect.stringMatching(/Opens offline$/) });
      expect(await card(other)).toMatchObject({ footer: '35 min' });
    });
  });

  it('counts a server it cannot reach as no connection, but never a refused sign-in', async () => {
    library.error = { response: { status: 503 } };
    await open(async (screen, card) => {
      expect(status(screen).disconnected).toBe(true);
      expect((await card(kept)).footer).toBe('Opens offline');
      const empty = createRoot({ textComponentTypes: ['Text'] });
      const list = screen.container.queryAll(node => node.type === 'FlatList')[0];
      await act(async () => empty.render(React.createElement(list.props.ListEmptyComponent)));
      const button = empty.container.queryAll(node => node.type === 'TouchableOpacity').at(-1)!;
      await act(async () => button.props.onPress());
      expect(library.push).toHaveBeenCalledWith('/offline-recipes');
      await act(async () => empty.unmount());
    });
    for (const code of [401, 403]) {
      library.error = { response: { status: code } };
      await open(async (screen, card) => {
        expect(status(screen).disconnected).toBe(false);
        expect((await card(kept)).footer).toBe('35 min');
      });
    }
  });

  it('offers to look for recipes to check only while pages are on a server it can reach', async () => {
    const find = (screen: ReturnType<typeof createRoot>) => menu(screen).find(node => node.props.accessibilityLabel === 'Find recipes that need a check');
    await open(async (screen) => {
      await act(async () => find(screen)!.props.onPress());
      expect(screen.container.queryAll(node => node.type === 'LibraryStatus')[0].props.checking).toBe(true);
    });
    library.offline.disconnected = true;
    await open(async (screen) => expect(find(screen)).toBeUndefined());
    library.offline.disconnected = false; library.error = { response: { status: 503 } };
    await open(async (screen) => expect(find(screen)).toBeUndefined());
    library.error = null; library.hasMoreOwn = false; library.hasMoreSaved = false;
    await open(async (screen) => expect(find(screen)).toBeUndefined());
  });

  it('opens the ingredient search from the row above the search field', async () => {
    await open(async (screen) => {
      await act(async () => screen.container.queryAll(node => node.type === 'StatusChip' && node.props.label === 'What can I make?')[0].props.onPress());
      expect(library.push).toHaveBeenCalledWith('/ingredient-search');
    });
  });
});

describe('Library card VoiceOver focus', () => {
  it.each([false, true])('focuses the labelled card, not its long-press wrapper (grid: %s)', async (isGrid) => {
    library.isGrid = isGrid;
    library.cached = [recipe('needs_review')];
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const row = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      const list = renderer.container.queryAll(instance => instance.type === 'FlatList')[0];
      await act(async () => row.render(list.props.renderItem({ item: library.cached[0], index: 0 })));

      const wrapper = row.container.queryAll(instance => instance.type === 'TouchableOpacity' && !!instance.props.onLongPress)[0];
      expect(wrapper.props.accessible).toBe(false);
      const card = row.container.queryAll(instance => instance.type === 'ScalePressable')[0];
      expect(card.props.accessibilityRole).toBe('button');
      expect(card.props.accessibilityLabel).toBe(
        'Chicken Kelaguen, Some recipe details are uncertain, Website, Saved',
      );
      expect(card.props.accessibilityState).toBeUndefined();
    } finally {
      await act(async () => row.unmount());
      await act(async () => renderer.unmount());
    }
  });
});

describe('Library spacing under the header (UI-08)', () => {
  it('starts the Recipes list one under-header gap below the large title', async () => {
    library.cached = [recipe('needs_review')];
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      const list = renderer.container.queryAll(instance => instance.type === 'FlatList')[0];
      expect(flatStyle(list.props.contentContainerStyle).paddingTop).toBe(16);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('starts the Collections view one under-header gap below the large title', async () => {
    library.cached = [recipe('ready')];
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const header = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      await act(async () => header.render(renderer.container.queryAll(n => n.type === 'FlatList')[0].props.ListHeaderComponent));
      await act(async () => header.container.queryAll(n => n.type === 'SegmentedControl')[0].props.onChange('collections'));
      const scroll = renderer.container.queryAll(n => n.type === 'ScrollView')[0];
      expect(scroll.props.contentInsetAdjustmentBehavior).toBe('automatic');
      expect(flatStyle(scroll.props.contentContainerStyle).paddingTop).toBe(16);
    } finally { await act(async () => header.unmount()); await act(async () => renderer.unmount()); }
  });

  it('insets the loading skeleton below the large-title bar, one under-header gap down', async () => {
    library.loading = true;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      expect(renderer.container.queryAll(n => n.type === 'FlatList')).toHaveLength(0);
      // A scroll view, not a plain view, so iOS starts it below the translucent bar instead of at y=0 behind it.
      const loading = renderer.container.queryAll(n => n.props.testID === 'library-loading')[0];
      expect(loading.type).toBe('ScrollView');
      expect(loading.props.contentInsetAdjustmentBehavior).toBe('automatic');
      expect(flatStyle(loading.props.contentContainerStyle).paddingTop).toBe(16);
    } finally { await act(async () => renderer.unmount()); }
  });
});

describe('Saved library filtering', () => {
  it.each([true, false])('announces the server saved state outside the cached saved page (%s)', async isSaved => {
    const item = { ...recipe('ready'), id: 'outside-page', is_saved: isSaved };
    library.cached = isSaved ? [] : [item];
    const screen = createRoot();
    const row = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => screen.render(<HistoryScreen />));
      const list = screen.container.queryAll(node => node.type === 'FlatList')[0];
      await act(async () => row.render(list.props.renderItem({ item, index: 0 })));
      const card = row.container.queryAll(node => node.type === 'ScalePressable')[0];
      expect(card.props.accessibilityLabel.endsWith(', Saved')).toBe(isSaved);
    } finally {
      await act(async () => row.unmount());
      await act(async () => screen.unmount());
    }
  });

  it.each([false, true])('uses authoritative saved results, including an empty page (%s)', async empty => {
    library.cached = [{ ...recipe('ready'), id: 'cached-match', title: 'Rice from cached page' }];
    library.search = empty ? [] : [{ ...recipe('ready'), id: 'older-saved-match', title: 'Rice outside cached page' }];
    library.hasMoreSearch = !empty;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      await act(async () => {
        renderer.container.queryAll(instance => instance.type === 'FilterBottomSheet')[0].props.onApply({ sourceFilter: 'website', timeFilter: 'all', selectedTags: [], ownershipFilter: 'saved' });
      });
      expect(library.filters).toMatchObject({ ownership: 'saved', sourceType: 'website' });
      const list = renderer.container.queryAll(instance => instance.type === 'FlatList')[0];
      expect(list.props.data).toEqual(library.search);
      if (empty) {
        const emptyView = createRoot({ textComponentTypes: ['Text'] });
        try {
          await act(async () => emptyView.render(React.createElement(list.props.ListEmptyComponent)));
          expect(emptyView.container.queryAll(instance => instance.props.children === 'No recipes match')).toHaveLength(1);
          expect(emptyView.container.queryAll(instance => instance.props.children === 'Add Your First Recipe')).toHaveLength(0);
          await act(async () => emptyView.container.queryAll(instance => instance.type === 'TouchableOpacity')[0].props.onPress());
          expect(renderer.container.queryAll(instance => instance.type === 'FilterBottomSheet')[0].props.initialFilters.ownershipFilter).toBe('all');
          expect(library.filters.query).toBe('');
          expect(library.filters.ownership).toBe('all');
          expect(renderer.container.queryAll(instance => instance.type === 'FlatList')[0].props.data).toEqual(library.cached);
        } finally { await act(async () => emptyView.unmount()); }
      }
      if (!empty) {
        const footer = createRoot({ textComponentTypes: ['Text'] });
        try {
          await act(async () => footer.render(React.createElement(list.props.ListFooterComponent)));
          await act(async () => footer.container.queryAll(instance => instance.type === 'TouchableOpacity')[0].props.onPress());
        } finally { await act(async () => footer.unmount()); }
        expect(library.moreSearch).toHaveBeenCalledOnce();
        expect(library.moreSaved).not.toHaveBeenCalled();
        expect(library.moreOwn).not.toHaveBeenCalled();
      }
    } finally { await act(async () => renderer.unmount()); }
  });
});

describe('Library shown selection', () => {
  it('returns to Recipes when selection starts from Collections, so Cancel and the selection bar are reachable', async () => {
    library.cached = [{ ...recipe('ready'), id: 'one' }];
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const header = createRoot({ textComponentTypes: ['Text'] });
    const list = () => renderer.container.queryAll(n => n.type === 'FlatList')[0];
    try {
      await act(async () => renderer.render(<HistoryScreen />));
      await act(async () => header.render(list().props.ListHeaderComponent));
      await act(async () => header.container.queryAll(n => n.type === 'SegmentedControl')[0].props.onChange('collections'));
      expect(list()).toBeUndefined();
      expect(renderer.container.queryAll(n => n.type === 'EmptyState').length).toBeGreaterThan(0);
      await act(async () => renderer.container.queryAll(n => n.props.accessibilityLabel === 'Select recipes')[0].props.onPress());
      expect(list()).toBeDefined();
      await act(async () => header.render(list().props.ListHeaderComponent));
      expect(header.container.queryAll(n => n.props.children === 'Cancel')).toHaveLength(1);
      expect(header.container.queryAll(n => n.props.accessibilityLabel === 'Add selected recipes to collection')).toHaveLength(1);
    } finally { await act(async () => header.unmount()); await act(async () => renderer.unmount()); }
  });
  it('selects the displayed page without claiming the full server library', async () => {
    library.ownTotal = 100;
    library.cached = Array.from({ length: 25 }, (_, i) => ({ ...recipe('ready'), id: `saved-${i}` }));
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => renderer.render(<HistoryScreen />));
    await act(async () => renderer.container.queryAll(n => n.props.accessibilityLabel === 'Select recipes')[0].props.onPress());
    const header = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => header.render(renderer.container.queryAll(n => n.type === 'FlatList')[0].props.ListHeaderComponent));
    const select = header.container.queryAll(n => n.type === 'TouchableOpacity' && n.children.some(c => typeof c !== 'string' && c.props.children === 'Select shown'))[0];
    await act(async () => select.props.onPress());
    await act(async () => header.render(renderer.container.queryAll(n => n.type === 'FlatList')[0].props.ListHeaderComponent));
    const bulk = renderer.container.queryAll(n => n.type === 'BulkAddToCollectionModal')[0];
    expect(bulk.props.recipeIds).toHaveLength(20);
    expect(header.container.queryAll(n => n.props.children === 'Deselect all')).toHaveLength(1);
    const add = header.container.queryAll(n => n.props.accessibilityLabel === 'Add selected recipes to collection')[0];
    expect(add.props.disabled).toBe(false);
    await act(async () => add.props.onPress());
    expect(renderer.container.queryAll(n => n.type === 'BulkAddToCollectionModal')[0].props.visible).toBe(true);
    await act(async () => header.unmount());
    await act(async () => renderer.unmount());
  });
});

describe('Library count removal', () => {
  const countText = (renderer: ReturnType<typeof createRoot>) =>
    renderer.container.queryAll(instance => instance.type === 'Text' && /^\d+( of \d+)? recipes?$/.test(String(instance.props.children)))
      .map(instance => instance.props.children);

  it('omits the count row when a source narrows the matches', async () => {
    library.ownTotal = 100; library.savedTotal = 72; library.searchTotal = 17;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<HistoryScreen />));
      const sheet = renderer.container.queryAll(n => n.type === 'FilterBottomSheet')[0];
      await act(async () => sheet.props.onApply({ sourceFilter: 'tiktok', timeFilter: 'all', selectedTags: [], ownershipFilter: 'all' }));
      expect(countText(renderer)).toEqual([]);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('omits counts for the full library and saved-only view', async () => {
    library.ownTotal = 100; library.savedTotal = 72;
    library.cached = [recipe('ready')];
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<HistoryScreen />));
      expect(countText(renderer)).toEqual([]);
      await act(async () => renderer.container.queryAll(n => n.type === 'FilterBottomSheet')[0].props.onApply({ sourceFilter: 'all', timeFilter: 'all', selectedTags: [], ownershipFilter: 'saved' }));
      expect(countText(renderer)).toEqual([]);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('omits count rows while paginating filtered results', async () => {
    library.ownTotal = 100;
    library.searchTotal = 37;
    // Only the first page of matches is loaded; the count must not use its length.
    library.search = Array.from({ length: 20 }, (_, index) => ({ ...recipe('ready'), id: `match-${index}` }));
    library.hasMoreSearch = true;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(React.createElement(HistoryScreen)));
      expect(countText(renderer)).toEqual([]);
      await act(async () => {
        renderer.container.queryAll(instance => instance.type === 'FilterBottomSheet')[0].props.onApply({ sourceFilter: 'website', timeFilter: 'all', selectedTags: [], ownershipFilter: 'all' });
      });
      expect(countText(renderer)).toEqual([]);
    } finally { await act(async () => renderer.unmount()); }
  });
});

describe('Library collection recovery', () => {
  beforeEach(() => {
    Object.assign(library.collections, { data: undefined, isError: true });
  });

  async function renderLibrary(collections = false) {
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => { renderer.render(collections ? <CollectionsScreen /> : <HistoryScreen />); });
    return renderer;
  }

  it('opens Collections without a pull spinner while they refetch, so the page and its switch stay where they were (UI-07)', async () => {
    Object.assign(library.collections, { isRefetching: true });
    const renderer = await renderLibrary();
    try {
      await act(async () => renderer.container.queryAll(n => n.type === 'SegmentedControl')[0].props.onChange('collections'));
      const page = renderer.container.queryAll(n => n.type === 'ScrollView' && n.props.refreshControl)[0];
      expect(page.props.refreshControl.props.refreshing).toBe(false);
      await act(async () => { await page.props.refreshControl.props.onRefresh(); });
      expect(library.collections.refetch).toHaveBeenCalledOnce();
    } finally { Object.assign(library.collections, { isRefetching: undefined }); await act(async () => renderer.unmount()); }
  });

  it('offers an explicit retry after the initial collection request fails', async () => {
    const renderer = await renderLibrary(true);
    try {
      expect(renderer.container.queryAll(instance =>
        instance.props.children === 'Couldn’t load your collections. Check your connection and try again.',
      )).toHaveLength(1);
      const retry = renderer.container.queryAll(instance => instance.props.title === 'Try again')[0];
      await act(async () => { retry.props.onPress(); });
      expect(library.collections.refetch).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('retains cached collection cards and disables retry while reconnecting', async () => {
    library.collections.data = [{ id: 'collection-1', name: 'Weeknight dinners', recipe_count: 1 } as Collection];
    library.collections.isFetching = true;
    const renderer = await renderLibrary(true);
    try {
      expect(renderer.container.queryAll(instance => instance.props.children === 'Weeknight dinners')).toHaveLength(1);
      expect(renderer.container.queryAll(instance => instance.props.accessibilityLabel === 'Weeknight dinners, 1 recipe').length).toBeGreaterThan(0);
      expect(renderer.container.queryAll(instance =>
        instance.props.children === 'Couldn’t refresh your collections. Your last loaded collections are still shown.',
      )).toHaveLength(1);
      expect(renderer.container.queryAll(instance => instance.props.title === 'Trying again…')[0].props.disabled).toBe(true);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps creation available without claiming the failed cached list is empty', async () => {
    library.collections.data = [];
    const renderer = await renderLibrary(true);
    try {
      expect(renderer.container.queryAll(instance =>
        instance.props.children === 'Create your first collection to organize recipes',
      )).toHaveLength(0);
      const create = renderer.container.queryAll(instance => instance.type === 'Button' && instance.props.title === 'New collection')[0];
      await act(async () => { create.props.onPress(); });
      expect(renderer.container.queryAll(instance => instance.type === 'CreateCollectionModal')[0].props.visible).toBe(true);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('refreshes Library recipes without fetching the separate Collections screen', async () => {
    const renderer = await renderLibrary();
    try {
      const list = renderer.container.queryAll(instance => instance.type === 'FlatList')[0];
      await act(async () => { await list.props.refreshControl.props.onRefresh(); });
      expect(library.collections.refetch).not.toHaveBeenCalled();
      expect(library.refetchRecipes).toHaveBeenCalledOnce();
      expect(library.refetchSaved).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('does not display collection errors or refetch collections for a guest', async () => {
    library.signedIn = false;
    const renderer = await renderLibrary();
    try {
      expect(renderer.container.queryAll(instance => instance.props.accessibilityRole === 'alert')).toHaveLength(0);
      const list = renderer.container.queryAll(instance => instance.type === 'FlatList')[0];
      await act(async () => { await list.props.refreshControl.props.onRefresh(); });
      expect(library.collections.refetch).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('shows the guest sign-in prompt inside the scrolling content, never as a bottom sibling under the tab bar', async () => {
    library.signedIn = false;
    const library_ = await renderLibrary();
    const collections = await renderLibrary(true);
    try {
      const list = library_.container.queryAll(n => n.type === 'FlatList')[0];
      expect(list.queryAll(n => n.type === 'SignInBanner')).toHaveLength(1);
      expect(library_.container.queryAll(n => n.type === 'SignInBanner')).toHaveLength(1);
      // What the app does, and nothing to search or filter until there are recipes of theirs.
      expect(list.queryAll(n => n.type === 'SignInBanner')[0].props.detail).toContain('turns cooking videos');
      expect(library_.container.queryAll(n => n.type === 'SearchRow')).toHaveLength(0);
      expect(library_.container.queryAll(n => n.props.accessibilityLabel === 'Select recipes')).toHaveLength(0);
      const scroll = collections.container.queryAll(n => n.type === 'ScrollView')[0];
      expect(scroll.props.contentInsetAdjustmentBehavior).toBe('automatic');
      expect(scroll.queryAll(n => n.type === 'SignInBanner')).toHaveLength(1);
      expect(collections.container.queryAll(n => n.type === 'SignInBanner')).toHaveLength(1);
    } finally { await act(async () => { library_.unmount(); collections.unmount(); }); }
  });
});


describe('Library browse controls', () => {
  it('invites a first recipe only once the library has loaded and is empty, with nothing to search yet', async () => {
    library.cached = []; library.own = [];
    const show = async () => {
      const renderer = createRoot(); const empty = createRoot();
      await act(async () => renderer.render(<HistoryScreen />));
      const list = renderer.container.queryAll(n => n.type === 'FlatList')[0];
      await act(async () => empty.render(React.createElement(list.props.ListEmptyComponent)));
      return { empty, searchRows: list.queryAll(n => n.type === 'SearchRow').length, end: () => act(async () => { empty.unmount(); renderer.unmount(); }) };
    };
    const loaded = await show();
    try {
      expect(loaded.searchRows).toBe(0);
      expect(loaded.empty.container.queryAll(n => n.type === 'EmptyState')[0].props).toMatchObject({ title: 'Start with a family recipe' });
      library.push.mockReset();
      for (const title of ['Write a recipe', 'Import one']) await act(async () => loaded.empty.container.queryAll(n => n.type === 'Button' && n.props.title === title)[0].props.onPress());
      expect(library.push.mock.calls).toEqual([['/add-recipe'], ['/']]);
    } finally { await loaded.end(); }

    // No connection and nothing kept: the recipes exist, so don't say there are none.
    library.loaded = false; library.offline.disconnected = true;
    const waiting = await show();
    try {
      expect(waiting.searchRows).toBe(1);
      expect(waiting.empty.container.queryAll(n => n.type === 'EmptyState')).toHaveLength(0);
      expect(waiting.empty.container.queryAll(n => n.props.children === 'Couldn’t load your recipes')).toHaveLength(1);
    } finally { await waiting.end(); library.offline.disconnected = false; }

    // Connected, and the account still being checked: they are on their way, so nothing has failed.
    const checking = createRoot();
    try {
      await act(async () => checking.render(<HistoryScreen />));
      expect(checking.container.queryAll(n => n.type === 'SkeletonRecipeList')).toHaveLength(1);
      expect(checking.container.queryAll(n => n.type === 'FlatList')).toHaveLength(0);
    } finally { await act(async () => checking.unmount()); }

    // The check itself failed: say so, and Try Again runs it again rather than lists that can't answer yet.
    library.accountFailed = true;
    const failed = await show();
    try {
      expect(failed.empty.container.queryAll(n => n.props.children === 'Couldn’t load your recipes')).toHaveLength(1);
      library.refetchRecipes.mockClear();
      await act(async () => failed.empty.container.queryAll(n => n.type === 'TouchableOpacity')[0].props.onPress());
      expect(library.checkAccount).toHaveBeenCalledOnce();
      expect(library.refetchRecipes).not.toHaveBeenCalled();
    } finally { await failed.end(); }

    // An account this phone already knows, in an outage: the lists failed themselves, so one Try Again reloads them.
    library.account = { id: 'owner' }; library.error = new Error('down'); library.checkAccount.mockClear();
    const outage = await show();
    try {
      await act(async () => outage.empty.container.queryAll(n => n.type === 'TouchableOpacity')[0].props.onPress());
      expect(library.refetchRecipes).toHaveBeenCalledOnce();
      expect(library.checkAccount).not.toHaveBeenCalled();
    } finally { await outage.end(); library.accountFailed = false; library.account = undefined; library.error = null; library.loaded = true; }

    library.signedIn = false;
    const guest = await show();
    try { expect(guest.empty.container.queryAll(n => ['EmptyState', 'Button', 'TouchableOpacity'].includes(String(n.type)))).toHaveLength(0); } finally { await guest.end(); library.signedIn = true; }
  });

  it('searches the library in place and opens the existing filter sheet from the filter button', async () => {
    library.cached = [recipe('ready')];
    const renderer = createRoot();
    const header = createRoot();
    try {
      await act(async () => renderer.render(<HistoryScreen />));
      expect(renderer.container.queryAll(n => n.type === 'Input')).toHaveLength(0);
      const list = () => renderer.container.queryAll(n => n.type === 'FlatList')[0];
      await act(async () => header.render(list().props.ListHeaderComponent));
      const field = header.container.queryAll(n => n.type === 'SearchField')[0];
      expect(field.props.placeholder).toBe('Search your recipes');
      await act(async () => header.container.queryAll(n => n.type === 'FilterButton')[0].props.onPress());
      const sheet = () => renderer.container.queryAll(n => n.type === 'FilterBottomSheet')[0];
      expect(sheet().props.visible).toBe(true);
      await act(async () => sheet().props.onApply({ sourceFilter: 'manual', timeFilter: 'quick', selectedTags: ['dinner'], ownershipFilter: 'saved' }));
      await act(async () => header.render(list().props.ListHeaderComponent));
      expect(header.container.queryAll(n => n.props.accessibilityLabel === 'Clear library filters')).toHaveLength(1);
      expect(header.container.queryAll(n => n.type === 'FilterButton')[0].props.count).toBe(4);
      expect(header.container.queryAll(n => typeof n.props.children === 'string' && n.props.children.startsWith('Showing: '))[0].props.children)
        .toBe('Showing: Written in Håfa, Under 30 min, Dinner, Saved');
      await act(async () => header.container.queryAll(n => n.props.accessibilityLabel === 'Clear library filters')[0].props.onPress());
      expect(sheet().props.initialFilters).toMatchObject({ sourceFilter: 'all', timeFilter: 'all', selectedTags: [], ownershipFilter: 'all' });
    } finally { await act(async () => header.unmount()); await act(async () => renderer.unmount()); }
  });
  it('filters the loaded library to recipes needing a check', async () => {
    library.hasMoreOwn = false; library.hasMoreSaved = false;
    library.cached = [{ ...recipe('ready'), id: 'ready' }, recipe('needs_review')];
    const renderer = createRoot(), header = createRoot();
    try {
      await act(async () => renderer.render(<HistoryScreen />));
      const list = () => renderer.container.queryAll(n => n.type === 'FlatList')[0];
      await act(async () => header.render(list().props.ListHeaderComponent));
      const links = header.container.queryAll(n => n.type === 'LibraryStatus')[0];
      expect(links.props.needsCheck).toBe(1);
      await act(async () => links.props.onNeedsCheck());
      expect(list().props.data.map((r: any) => r.id)).toEqual(['recipe-1']);
    } finally { await act(async () => header.unmount()); await act(async () => renderer.unmount()); }
  });
});

it('uses a single column at the updated accessibility threshold', async () => {
  library.isGrid = true; library.fontScale = 1.3;
  const renderer = createRoot();
  try {
    await act(async () => renderer.render(<HistoryScreen />));
    const list = renderer.container.queryAll(n => n.type === 'FlatList')[0];
    expect(list.props.numColumns).toBe(1);
    expect(list.props.columnWrapperStyle).toBeUndefined();
  } finally { library.fontScale = 1; await act(async () => renderer.unmount()); }
});

describe('Needs a check pagination', () => {
  it.each(['own', 'saved', 'search'] as const)('finds an unchecked recipe beyond the first %s page before showing no matches', async source => {
    const firstPage = Array.from({ length: 20 }, (_, i) => ({ ...recipe('ready'), id: `ready-${i}` }));
    library.hasMoreOwn = source === 'own'; library.hasMoreSaved = source === 'saved'; library.hasMoreSearch = source === 'search';
    if (source === 'own') library.own = firstPage;
    if (source === 'saved') library.cached = firstPage;
    if (source === 'search') library.search = firstPage;
    const r = createRoot(), empty = createRoot();
    try {
      await act(async () => r.render(<HistoryScreen />));
      if (source === 'search') await act(async () => r.container.queryAll(n => n.type === 'FilterBottomSheet')[0].props.onApply({ sourceFilter: 'website', timeFilter: 'all', selectedTags: [], ownershipFilter: 'all' }));
      const list = () => r.container.queryAll(n => n.type === 'FlatList')[0];
      const status = () => r.container.queryAll(n => n.type === 'LibraryStatus')[0];
      expect(status().props.needsCheck).toBeUndefined();
      await act(async () => status().props.onNeedsCheck());
      const next = source === 'own' ? library.moreOwn : source === 'saved' ? library.moreSaved : library.moreSearch;
      expect(next).toHaveBeenCalledOnce();
      await act(async () => empty.render(React.createElement(list().props.ListEmptyComponent)));
      expect(empty.container.queryAll(n => n.props.accessibilityLabel === 'Looking for recipes needing a check')).toHaveLength(1);
      const match = { ...recipe('needs_review'), id: 'second-page-check' };
      if (source === 'own') { library.own = [...firstPage, match]; library.hasMoreOwn = false; }
      if (source === 'saved') { library.cached = [...firstPage, match]; library.hasMoreSaved = false; }
      if (source === 'search') { library.search = [...firstPage, match]; library.hasMoreSearch = false; }
      await act(async () => r.render(<HistoryScreen />));
      expect(list().props.data.map((item: RecipeListItem) => item.id)).toEqual(['second-page-check']);
      expect(status().props.needsCheck).toBe(1);
    } finally { await act(async () => empty.unmount()); await act(async () => r.unmount()); }
  });

  it('only shows no matches after exhausting pages, and does not overlap an in-flight fetch', async () => {
    library.own = [recipe('ready')]; library.hasMoreSaved = false; library.fetchingOwn = true;
    const r = createRoot(), empty = createRoot();
    try {
      await act(async () => r.render(<HistoryScreen />));
      const list = () => r.container.queryAll(n => n.type === 'FlatList')[0];
      await act(async () => r.container.queryAll(n => n.type === 'LibraryStatus')[0].props.onNeedsCheck());
      expect(library.moreOwn).not.toHaveBeenCalled();
      library.fetchingOwn = false; library.hasMoreOwn = false;
      await act(async () => r.render(<HistoryScreen />));
      await act(async () => empty.render(React.createElement(list().props.ListEmptyComponent)));
      expect(empty.container.queryAll(n => n.type === 'Text' && n.props.children === 'No recipes match')).toHaveLength(1);
      expect(r.container.queryAll(n => n.type === 'LibraryStatus')[0].props.needsCheck).toBe(0);
    } finally { await act(async () => empty.unmount()); await act(async () => r.unmount()); }
  });
});

describe('Library list layout, route tags, and full tag filtering', () => {
  it('renders list view RecipeCard as a compact horizontal row instead of a full-width square photo card', async () => {
    const renderer = await renderCard(RecipeCard, 'ready');
    try {
      const pressable = renderer.container.queryAll(n => n.type === 'ScalePressable')[0];
      expect(flatStyle(pressable.props.style).flexDirection).toBe('row');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('opens Library filtered by initialTag, merges all recipe tags beyond 10, and gives the switch enough room at large text', async () => {
    library.cached = [
      { ...recipe('ready'), id: 'r1', tags: ['chamoru', 'gluten free option'] },
    ];
    library.fontScale = 1.35;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const header = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<HistoryScreen initialTag="chamoru" />));
      expect(library.filters).toMatchObject({ tags: ['chamoru'] });
      const sheet = renderer.container.queryAll(n => n.type === 'FilterBottomSheet')[0];
      expect(sheet.props.popularTags.map((t: { tag: string }) => t.tag)).toContain('gluten free option');
      expect(sheet.props.popularTags.map((t: { tag: string }) => t.tag)).toContain('chamoru');
      await act(async () => header.render(renderer.container.queryAll(n => n.type === 'FlatList')[0].props.ListHeaderComponent));
      expect(header.container.queryAll(n => typeof n.props.children === 'string' && n.props.children.includes('CHamoru'))).toHaveLength(1);
      const switchWrap = header.container.queryAll(n => n.type === 'View' && typeof flatStyle(n.props.style).flexBasis === 'number')[0];
      expect(Number(flatStyle(switchWrap.props.style).flexBasis)).toBeGreaterThanOrEqual(270);
    } finally {
      library.fontScale = 1;
      await act(async () => header.unmount());
      await act(async () => renderer.unmount());
    }
  });
});
