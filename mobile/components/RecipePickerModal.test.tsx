import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecipeListItem } from '@/types/recipe';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/hooks/useKeyboardHeight', () => ({ useKeyboardHeight: () => mocks.keyboard }));
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: vi.fn() },
  // Draws what the list holds, as the real one does.
  FlatList: ({ ref, ...props }: any) => {
    React.useImperativeHandle(ref, () => ({ scrollToOffset: mocks.scrollToOffset }));
    return React.createElement('FlatList', props, props.ListHeaderComponent,
      ...(props.data.length ? props.data.map((item: any, index: number) => <React.Fragment key={item.id}>{props.renderItem({ item, index })}</React.Fragment>) : [props.ListEmptyComponent]),
      props.ListFooterComponent);
  },
  Image: 'Image',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Modal: 'Modal',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5 },
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  useWindowDimensions: () => mocks.window,
  View: 'View',
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@/components/chrome/motion', () => ({ PressScale: 'PressScale' }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', LIST_HEADER_TEXT_SCALE: 2, TextScaleContext: (await import('react')).createContext(1),
  Button: 'Button',
  Chip: 'Chip',
  Text: 'Text',
  View: 'View',
  useColors: () => ({
    background: '#fff', backgroundElevated: '#fff', border: '#ddd', card: '#fff', cardBorder: '#ddd',
    text: '#111', textSecondary: '#444', textMuted: '#666', warning: '#8a5a00',
    accentTint: mocks.theme === 'dark' ? '#1B3832' : '#E0F2EE',
    actionText: mocks.theme === 'dark' ? '#5DD3B6' : '#1E7F6E',
    ink: mocks.theme === 'dark' ? '#5DD3B6' : '#1E7F6E',
    onInk: mocks.theme === 'dark' ? '#00261F' : '#FFFFFF',
    tint: mocks.theme === 'dark' ? '#5DD3B6' : '#1E7F6E',
    onTint: mocks.theme === 'dark' ? '#00261F' : '#FFFFFF',
  }),
}));
const mocks = vi.hoisted(() => ({
  search: vi.fn(), fetchNextPage: vi.fn(), refetch: vi.fn(),
  error: false, loading: false, more: true, items: [] as any[], scrollToOffset: vi.fn(),
  keyboard: 0, window: { width: 390, height: 844, fontScale: 1, scale: 3 }, theme: 'light' as 'light' | 'dark',
}));
vi.mock('@/hooks/useRecipes', () => ({
  usePlannerRecipeSearch: (...args: unknown[]) => {
    mocks.search(...args);
    return { data: { pages: [{ items: mocks.items }] }, isError: mocks.error, isLoading: mocks.loading,
      hasNextPage: mocks.more, isFetchingNextPage: false, fetchNextPage: mocks.fetchNextPage,
      isFetching: false, refetch: mocks.refetch };
  },
  usePopularTags: () => ({ data: [
    { tag: 'baking', count: 2 },
    ...Array.from({ length: 8 }, (_, i) => ({ tag: `tag-${i}`, count: 1 })),
    { tag: 'chamoru', count: 3 },
  ] }),
}));
vi.mock('@/constants/Colors', () => ({
  layout: { margin: 16, gridGap: 16, section: 32, underHeader: 16 }, 
  fontSize: { xs: 12, sm: 14, md: 16, lg: 18 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { full: 999, md: 12, lg: 16 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
}));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/utils/haptics', () => ({ lightHaptic: vi.fn() }));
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

import { Alert } from 'react-native';
import RecipePickerModal, { RecipePickerRow } from './RecipePickerModal';

const colors = {
  background: '#fff', border: '#ddd', card: '#fff', cardBorder: '#ddd',
  text: '#111', textMuted: '#666', tint: '#155c52', warning: '#8a5a00',
} as any;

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
    servings: null,
    total_time: null,
    created_at: '2026-09-06T00:00:00Z',
    user_id: 'stable-app-user',
    extractor_display_name: 'Cook',
    is_public: false,
    review_state: reviewState,
  };
}

async function renderRow(reviewState: 'needs_review' | 'source_incomplete' | 'ready' | undefined) {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    renderer.render(React.createElement(RecipePickerRow, {
      item: recipe(reviewState),
      colors,
      onPress: vi.fn(),
    }));
  });
  return renderer;
}

describe('recipe picker readiness', () => {
  it.each([
    ['needs_review', 'Recipe needs review'],
    ['source_incomplete', 'Recipe needs source details'],
  ] as const)('renders %s on recipe choices', async (state, label) => {
    const renderer = await renderRow(state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === label,
      )).toHaveLength(1);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each(['ready', undefined] as const)('hides a badge for %s recipes', async (state) => {
    const renderer = await renderRow(state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel?.startsWith('Recipe needs'),
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('says each recipe once: its photo has nothing of its own to read', async () => {
    const renderer = await renderRow('ready');
    try {
      expect(renderer.container.queryAll((instance) => / photo$/.test(instance.props.accessibilityLabel ?? ''))).toHaveLength(0);
      expect(renderer.container.queryAll((instance) => instance.type === 'Text' && instance.props.children === 'Chicken Kelaguen')).toHaveLength(1);
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});

describe('planner scoped recipe search', () => {
  beforeEach(() => { vi.useRealTimers(); mocks.search.mockClear(); mocks.fetchNextPage.mockClear(); mocks.refetch.mockClear(); mocks.error = false; });
  it('searches beyond loaded pages, paginates Saved and remembers scope/query between slots', async () => {
    vi.useFakeTimers();
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onSelect={vi.fn()} />));
      expect(mocks.search).toHaveBeenLastCalledWith('all', expect.objectContaining({ query: '' }), true);
      const saved = renderer.container.queryAll(node => node.type === 'PressScale' && node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === 'Saved recipes')[0];
      await act(async () => saved.props.onPress());
      await act(async () => renderer.container.queryAll(node => node.type === 'TextInput')[0].props.onChangeText('Kelaguen'));
      await act(async () => vi.advanceTimersByTime(250));
      expect(mocks.search).toHaveBeenLastCalledWith('saved', expect.objectContaining({ query: 'Kelaguen' }), true);
      await act(async () => renderer.container.queryAll(node => node.type === 'FlatList')[0].props.onEndReached());
      expect(mocks.fetchNextPage).toHaveBeenCalledOnce();
      await act(async () => renderer.render(<RecipePickerModal visible={false} onClose={vi.fn()} onSelect={vi.fn()} />));
      expect(mocks.search).toHaveBeenLastCalledWith('saved', expect.objectContaining({ query: 'Kelaguen' }), false);
      await act(async () => renderer.render(<RecipePickerModal visible title="Add dinner" onClose={vi.fn()} onSelect={vi.fn()} />));
      expect(mocks.search).toHaveBeenLastCalledWith('saved', expect.objectContaining({ query: 'Kelaguen' }), true);
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('shows scope-specific errors and Retry, without triggering pagination after failure', async () => {
    mocks.error = true;
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onSelect={vi.fn()} />));
      const mine = renderer.container.queryAll(node => node.type === 'PressScale' && node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === 'Mine, my recipes')[0];
      expect(mine.props.accessibilityLabel).toBe('Mine, my recipes'); // Voice Control needs the word on the chip.
      await act(async () => mine.props.onPress());
      expect(renderer.container.queryAll(node => node.type === 'Text' && [node.props.children].flat().join('').startsWith('Couldn’t load your recipes.'))).toHaveLength(1);
      const retry = renderer.container.queryAll(node => node.props.accessibilityLabel === 'Retry recipe search')[0];
      await act(async () => retry.props.onPress());
      expect(mocks.refetch).toHaveBeenCalledOnce();
      await act(async () => renderer.container.queryAll(node => node.type === 'FlatList')[0].props.onEndReached());
      expect(mocks.fetchNextPage).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });
});

it.each(['light', 'dark'] as const)('pairs selected picker foregrounds and fills in %s mode', async theme => {
  mocks.theme = theme;
  const ink = theme === 'dark' ? '#5DD3B6' : '#1E7F6E';
  const onInk = theme === 'dark' ? '#00261F' : '#FFFFFF';
  const accentTint = theme === 'dark' ? '#1B3832' : '#E0F2EE';
  const renderer = createRoot();
  const flatten = (style: any) => Object.assign({}, ...(Array.isArray(style) ? style : [style]));
  const chip = (label: string) => renderer.container.queryAll(node => node.type === 'PressScale' && node.props.accessibilityLabel === label)[0];
  const filter = () => renderer.container.queryAll(node => node.props.testID === 'filter-button')[0];
  try {
    await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onSelect={vi.fn()} />));
    await act(async () => filter().props.onPress());
    for (const label of ['Under 30 min', 'Baking', 'CHamoru']) {
      await act(async () => chip(label).props.onPress());
      const surface = chip(label).queryAll(node => node.type === 'View')[0];
      const text = chip(label).queryAll(node => node.type === 'Text')[0];
      expect(flatten(surface.props.style).backgroundColor).toBe(ink);
      expect(flatten(text.props.style).color).toBe(onInk);
    }
    const filterViews = filter().queryAll(node => node.type === 'View');
    expect(flatten(filterViews[0].props.style).backgroundColor).toBe(accentTint);
    expect(filter().queryAll(node => node.type === 'Ionicons')[0].props.color).toBe(ink);
    expect(flatten(filterViews[1].props.style).backgroundColor).toBe(ink);
    expect(flatten(filter().queryAll(node => node.type === 'Text')[0].props.style).color).toBe(onInk);
  } finally { await act(async () => renderer.unmount()); mocks.theme = 'light'; }
});

describe('adding several recipes at once', () => {
  const choices = ['Red Rice', 'Kelaguen', 'Finadene'].map((title, index) => ({ ...recipe('ready'), id: `r${index}`, title }));
  async function open(onAddSelected: (recipes: RecipeListItem[]) => Promise<RecipeListItem[]>) {
    mocks.items = choices; vi.mocked(Alert.alert).mockClear();
    const renderer = createRoot({ textComponentTypes: ['Text'] }), onClose = vi.fn();
    await act(async () => renderer.render(<RecipePickerModal visible onClose={onClose} onAddSelected={onAddSelected} />));
    const rows = () => renderer.container.queryAll(node => node.props.accessibilityRole === 'checkbox');
    const button = () => renderer.container.queryAll(node => node.type === 'Button')[0];
    for (const index of [0, 1]) await act(async () => rows()[index].props.onPress());
    return { renderer, onClose, rows, button, close: async () => { await act(async () => renderer.unmount()); mocks.items = []; } };
  }

  it('adds once however often it’s tapped, and stays open until it’s done', async () => {
    let finish!: (failed: RecipeListItem[]) => void;
    const add = vi.fn(() => new Promise<RecipeListItem[]>(resolve => { finish = resolve; }));
    const { renderer, onClose, rows, button, close } = await open(add);
    try {
      expect(button().props.title).toBe('Add 2 recipes');
      const tapped = button();
      await act(async () => { void tapped.props.onPress(); void tapped.props.onPress(); });
      expect(add).toHaveBeenCalledExactlyOnceWith([choices[0], choices[1]]);
      const x = renderer.container.queryAll(node => node.props.accessibilityLabel === 'Close recipe picker')[0];
      expect(x.props.disabled).toBe(true);
      expect(rows().every(row => row.props.disabled)).toBe(true);
      await act(async () => { x.props.onPress(); renderer.container.queryAll(node => node.type === 'Modal')[0].props.onRequestClose(); rows()[2].props.onPress(); });
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => finish([]));
      expect(onClose).toHaveBeenCalledOnce();
      expect(Alert.alert).not.toHaveBeenCalled();
    } finally { await close(); }
  });

  it('says nothing to the next one opened when an answer comes after it was closed', async () => {
    let finish!: (failed: RecipeListItem[]) => void;
    mocks.items = choices;
    const renderer = createRoot({ textComponentTypes: ['Text'] }), onClose = vi.fn();
    const sheet = (visible: boolean) => act(async () => renderer.render(<RecipePickerModal visible={visible} onClose={onClose} onAddSelected={() => new Promise(resolve => { finish = resolve; })} />));
    const row = () => renderer.container.queryAll(node => node.type === 'TouchableOpacity' && node.props.activeOpacity === 0.7)[0];
    try {
      await sheet(true);
      await act(async () => row().props.onPress());
      await act(async () => { void renderer.container.queryAll(node => String(node.props.title).startsWith('Add 1'))[0].props.onPress(); });
      expect(renderer.container.queryAll(node => node.type === 'Modal')[0].props.allowSwipeDismissal).toBe(false);
      await sheet(false); await sheet(true);
      await act(async () => row().props.onPress());
      vi.mocked(Alert.alert).mockClear();
      await act(async () => finish([choices[0]]));
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(row().props.accessibilityState.checked).toBe(true);
    } finally { await act(async () => renderer.unmount()); mocks.items = []; }
  });

  it('keeps only the ones that failed ticked, and says so', async () => {
    const add = vi.fn().mockResolvedValueOnce([choices[1]]).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    const { onClose, rows, button, close } = await open(add);
    try {
      await act(async () => button().props.onPress());
      expect(Alert.alert).toHaveBeenLastCalledWith('Couldn’t add all recipes', '1 added, 1 couldn’t be added. Try again.');
      expect(rows().map(row => row.props.accessibilityState.checked)).toEqual([false, true, false]);
      await act(async () => button().props.onPress());
      expect(Alert.alert).toHaveBeenLastCalledWith('Couldn’t add all recipes', 'Check your connection and try again.');
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => button().props.onPress());
      expect(add.mock.calls.map(([recipes]) => recipes.map((one: RecipeListItem) => one.id))).toEqual([['r0', 'r1'], ['r1'], ['r1']]);
      expect(onClose).toHaveBeenCalledOnce();
    } finally { await close(); }
  });
});

it('ignores a recipe tapped while the sheet slides away', async () => {
  mocks.items = [recipe('ready')];
  const renderer = createRoot({ textComponentTypes: ['Text'] }), onSelect = vi.fn();
  const tap = () => act(async () => renderer.container.queryAll(node => node.type === 'TouchableOpacity' && node.props.activeOpacity === 0.7)[0].props.onPress());
  try {
    await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onSelect={onSelect} />));
    await tap();
    await act(async () => renderer.render(<RecipePickerModal visible={false} onClose={vi.fn()} onSelect={onSelect} />));
    await tap();
    expect(onSelect).toHaveBeenCalledOnce();
  } finally { await act(async () => renderer.unmount()); mocks.items = []; }
});

describe('room for the recipes', () => {
  const where = (renderer: ReturnType<typeof createRoot>) => {
    const inside = (type: string, find: (node: any) => boolean) => renderer.container.queryAll(node => node.type === type)[0].queryAll(find).length > 0;
    const scope = (node: any) => node.props.accessibilityLabel === 'Saved recipes';
    return {
      scopeScrolls: inside('FlatList', scope), searchScrolls: inside('FlatList', node => node.props.testID === 'search-field'),
      addButton: renderer.container.queryAll(node => node.type === 'Button').length > 0,
    };
  };
  it.each([1, 3.57])('scrolls open filters with the list, and the search stays put (text at %s)', async fontScale => {
    mocks.window = { width: 320, height: 568, fontScale, scale: 2 }; mocks.scrollToOffset.mockClear();
    const renderer = createRoot({ textComponentTypes: ['Text'] }), large = fontScale > 1;
    const press = (label: string) => act(async () => renderer.container.queryAll(node => node.type !== 'Text' && node.props.accessibilityLabel === label)[0].props.onPress());
    try {
      await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onAddSelected={vi.fn()} />));
      expect(where(renderer)).toEqual({ scopeScrolls: large, searchScrolls: false, addButton: true });
      mocks.keyboard = 300;
      await act(async () => renderer.render(<RecipePickerModal visible onClose={vi.fn()} onAddSelected={vi.fn()} />));
      await press('Filter');
      expect(mocks.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
      expect(where(renderer)).toEqual({ scopeScrolls: true, searchScrolls: false, addButton: !large });
      await press('Baking');
      expect(mocks.search).toHaveBeenLastCalledWith('all', expect.objectContaining({ tags: ['baking'] }), true);
      const clear = renderer.container.queryAll(node => node.type === 'TouchableOpacity' && node.queryAll(one => [one.props.children].flat().join('').trim() === 'Clear filters').length > 0);
      expect(clear).toHaveLength(2); // Beside the filters, and where the recipes would be.
      for (const one of clear) expect(one.props.style.minHeight).toBe(44);
      await act(async () => clear[1].props.onPress());
      expect(mocks.search).toHaveBeenLastCalledWith('all', expect.objectContaining({ tags: [] }), true);
    } finally { await act(async () => renderer.unmount()); mocks.keyboard = 0; mocks.window = { width: 390, height: 844, fontScale: 1, scale: 3 }; }
  });
});
