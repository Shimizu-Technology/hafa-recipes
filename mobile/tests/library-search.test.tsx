vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => state.active }));
vi.mock('@/lib/recipeSource', () => ({ getRecipeSourcePresentation: () => ({ label: 'Website' }) }));
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ signedIn: true, error: false, debounced: null as string | null, fetching: false, fetchingNext: false, enabled: false, publicEnabled: false, platform: 'ios', generation: 1, filters: {} as any, push: vi.fn(), next: vi.fn(), focus: vi.fn(), blur: vi.fn(), listeners: {} as Record<string, (event: any) => void>, active: true, navigation: { addListener: (name: string, on: any) => { state.listeners[name] = on; return () => { if (state.listeners[name] === on) delete state.listeners[name]; }; } } as any }));
vi.mock('expo-router', () => ({ Stack: { SearchBar: React.forwardRef((props: any, ref: any) => { React.useImperativeHandle(ref, () => ({ setText: vi.fn(), focus: state.focus, blur: state.blur })); return React.createElement('SearchBar', props); }) }, useNavigation: () => state.navigation, useRouter: () => ({ push: state.push }) }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: state.signedIn }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', View: 'View', StyleSheet: { create: (s: any) => s, absoluteFill: {} }, Platform: { get OS() { return state.platform; } }, Pressable: 'Pressable', FlatList: ({ data, renderItem, ListHeaderComponent, ...props }: any) => <>{React.createElement('List', props)}{ListHeaderComponent}{data.map((item: any) => <React.Fragment key={item.id}>{renderItem({ item })}</React.Fragment>)}</> }));
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/lib/offlineRecipes', () => ({ offlineRecipes: { onRetire: vi.fn() } }));
vi.mock('@/lib/recipeQueryScope', () => ({ recipeScope: () => state.generation }));
vi.mock('@/components/Themed', () => ({ Card: 'Card', Text: 'Text', Input: 'Input', Button: 'Button', useColors: () => ({}) }));
vi.mock('@/components/SignInBanner', () => ({ SignInBanner: 'SignInBanner' }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => state.generation }));
vi.mock('@/hooks/useDebouncedSearchQuery', () => ({ useDebouncedSearchQuery: (q: string) => state.debounced ?? q }));
vi.mock('@/hooks/useRecipes', () => ({ useSavedRecipes: () => ({ total: 0 }), useSearchPublicRecipes: (_filters: any, enabled: boolean) => { state.publicEnabled = enabled; return ({ isError: state.error, refetch: vi.fn(), recipes: [{ id: 'public-a', title: 'Community chicken', extractor_display_name: 'Kai Santos' }], hasNextPage: false }); }, useRecipeCount: () => ({ data: { count: 6 } }), useSearchRecipes: (filters: any, enabled: boolean) => { state.filters = filters; state.enabled = enabled; return { isError: state.error, refetch: vi.fn(), isFetching: state.fetching, isFetchingNextPage: state.fetchingNext, recipes: [{ id: 'recipe-a', is_public: false, thumbnail_url: 'https://images.test/private-a.jpg', title: filters.query === 'Rice' ? 'Rice pilaf' : filters.query === 'Long' ? 'Lemon Garlic Chicken with Crispy Potatoes for a Weekend Gathering with Friends and Neighbors' : 'Chicken with herbs', total_time: '30 min' }], hasNextPage: true, fetchNextPage: state.next }; } }));
import SearchRoute from '@/app/search';
beforeEach(() => { state.signedIn = true; state.error = false; state.debounced = null; state.fetching = false; state.fetchingNext = false; state.next.mockClear(); state.push.mockClear(); state.focus.mockClear(); state.blur.mockClear(); state.active = true; });
const moved = (name: 'transitionStart' | 'transitionEnd', closing = false) => act(async () => state.listeners[name]!({ data: { closing } }));
it('brings the keyboard up once the screen has finished opening, and not on the way back from a recipe', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    expect(state.focus).not.toHaveBeenCalled();
    await moved('transitionEnd');
    expect(state.focus).toHaveBeenCalledOnce();
    state.active = false;
    await act(async () => r.render(<SearchRoute />));
    expect(state.blur).toHaveBeenCalledOnce();
    state.active = true;
    await act(async () => r.render(<SearchRoute />));
    await moved('transitionEnd');
    // Nor when the account changes under it.
    state.generation++;
    await act(async () => r.render(<SearchRoute />));
    await moved('transitionEnd');
    expect(state.focus).toHaveBeenCalledOnce();
  } finally { await act(async () => r.unmount()); }
});
it('leaves the keyboard down when she starts to leave, or opens another screen, first', async () => {
  for (const leave of [
    () => moved('transitionStart', true),
    async (r: any) => { state.active = false; await act(async () => r.render(<SearchRoute />)); state.active = true; await act(async () => r.render(<SearchRoute />)); },
  ]) {
    const r = createRoot();
    try {
      await act(async () => r.render(<SearchRoute />));
      await leave(r);
      await moved('transitionEnd', true);
      await moved('transitionEnd');
      expect(state.focus).not.toHaveBeenCalled();
    } finally { await act(async () => r.unmount()); }
  }
});
it('uses native library search, opens results, paginates, and clears query context for the next owner', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    let bar = r.container.queryAll(n => n.type === 'SearchBar')[0];
    expect(bar.props.placeholder).toBe('Search 6 recipes');
    expect(bar.props.autoFocus).toBe(true);
    await act(async () => bar.props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    expect(state.filters).toEqual({ query: 'Chicken', ownership: 'all' });
    const result = r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')[0];
    await act(async () => result.props.onPress());
    expect(state.push).toHaveBeenCalledWith('/recipe/recipe-a');
    await act(async () => r.container.queryAll(n => n.type === 'List')[0].props.onEndReached());
    expect(state.next).toHaveBeenCalledOnce();
    state.generation++;
    await act(async () => r.render(<SearchRoute />));
    expect(state.filters.query).toBe('');
  } finally { await act(async () => r.unmount()); }
});

it('offers one labelled web search field without an extra native header control', async () => {
  state.platform = 'web';
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    expect(r.container.queryAll(n => n.type === 'SearchBar')).toHaveLength(0);
    const fields = r.container.queryAll(n => n.type === 'Input');
    expect(fields).toHaveLength(1);
    expect(fields[0].props.accessibilityLabel).toBe('Search library recipes');
    await act(async () => fields[0].props.onChangeText('Chicken'));
    expect(state.filters.query).toBe('Chicken');
  } finally {
    await act(async () => r.unmount());
    state.platform = 'ios';
  }
});

it('orders library results before public results, remembers submitted searches, and retires history with the owner', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    const bar = () => r.container.queryAll(n => n.type === 'SearchBar')[0];
    await act(async () => bar().props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    const headings = r.container.queryAll(n => n.type === 'Text' && ['My recipes', 'Discover'].includes(n.props.children));
    expect(headings.map(n => n.props.children)).toEqual(['My recipes', 'Discover']);
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Community chicken')).toHaveLength(1);
    await act(async () => bar().props.onSearchButtonPress());
    await act(async () => bar().props.onCancelButtonPress());
    expect(r.container.queryAll(n => n.props.children === 'Recent searches')).toHaveLength(1);
    const recent = r.container.queryAll(n => n.type === 'Pressable' && n.children.some(c => typeof c !== 'string' && c.props.children === 'Chicken'))[0];
    await act(async () => recent.props.onPress());
    expect(state.filters.query).toBe('Chicken');
    state.generation++;
    await act(async () => r.render(<SearchRoute />));
    expect(r.container.queryAll(n => n.props.children === 'Recent searches')).toHaveLength(0);
    expect(r.container.queryAll(n => n.props.children === 'Search by ingredient')).toHaveLength(1);
  } finally { await act(async () => r.unmount()); }
});

it.each([false, true])('keeps Search rows mounted during a background/next-page fetch (%s)', async nextPage => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    state.fetching = true; state.fetchingNext = nextPage;
    await act(async () => r.render(<SearchRoute />));
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')).toHaveLength(1);
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Searching My recipes')).toHaveLength(0);
    await act(async () => r.container.queryAll(n => n.type === 'List')[0].props.onEndReached());
    expect(state.next).not.toHaveBeenCalled();
    const list = r.container.queryAll(n => n.type === 'List')[0];
    expect(Boolean(list.props.ListFooterComponent)).toBe(nextPage);
  } finally { await act(async () => r.unmount()); }
});
it('does not run a whitespace-only query', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: '   ' } }));
    expect(state.filters.query).toBe(''); expect(state.enabled).toBe(false); expect(state.publicEnabled).toBe(false);
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')).toHaveLength(0);
  } finally { await act(async () => r.unmount()); }
});
it('does not present a searched-empty library or cached rows to a guest', async () => {
  state.signedIn = false;
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    expect(state.enabled).toBe(false);
    expect(r.container.queryAll(n => n.type === 'SearchBar')[0].props.placeholder).toBe('Search recipes');
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')).toHaveLength(0);
    expect(r.container.queryAll(n => n.type === 'Text' && ['My recipes', 'No recipes found.'].includes(n.props.children))).toHaveLength(0);
    expect(r.container.queryAll(n => n.type === 'SignInBanner')).toHaveLength(1);
  } finally { await act(async () => r.unmount()); }
});

it('keeps cached private and public rows alongside refetch errors and retry actions', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    state.error = true;
    await act(async () => r.render(<SearchRoute />));
    for (const title of ['Chicken with herbs', 'Community chicken']) expect(r.container.queryAll(n => n.props.accessibilityLabel === title)).toHaveLength(1);
    expect(r.container.queryAll(n => n.type === 'Button' && n.props.title === 'Try again')).toHaveLength(2);
  } finally { await act(async () => r.unmount()); }
});
it('hides stale rows during the debounce interval and restores results for the new term', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    const bar = () => r.container.queryAll(n => n.type === 'SearchBar')[0];
    await act(async () => bar().props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    state.debounced = 'Chicken';
    await act(async () => bar().props.onChangeText({ nativeEvent: { text: 'Rice' } }));
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')).toHaveLength(0);
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Community chicken')).toHaveLength(0);
    expect(r.container.queryAll(n => n.props.accessibilityLabel?.startsWith('Searching '))).toHaveLength(2);
    state.debounced = 'Rice';
    await act(async () => r.render(<SearchRoute />));
    expect(state.filters.query).toBe('Rice');
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Rice pilaf')).toHaveLength(1);
    expect(r.container.queryAll(n => n.props.accessibilityLabel === 'Chicken with herbs')).toHaveLength(0);
  } finally { await act(async () => r.unmount()); }
});

it('renders private Search thumbnails through the authority-bound component without a disk cache and retires them for the next owner', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: 'Chicken' } }));
    // Exercise the real RecipeThumbnail rather than replacing it with a test double.
    expect(r.container.queryAll(n => n.type === 'Ionicons' && n.props.name === 'restaurant-outline').length).toBeGreaterThan(0);
    const photo = r.container.queryAll(n => n.type === 'Image' && n.props.source?.uri === 'https://images.test/private-a.jpg')[0];
    expect(photo.props.cachePolicy).toBe('none');
    state.generation++;
    await act(async () => r.render(<SearchRoute />));
    expect(r.container.queryAll(n => n.type === 'Image')).toHaveLength(0);
    expect(state.filters.query).toBe('');
  } finally { await act(async () => r.unmount()); }
});

 it('keeps a long result title readable and opens the same recipe', async () => {
  const r = createRoot();
  try {
    await act(async () => r.render(<SearchRoute />));
    await act(async () => r.container.queryAll(n => n.type === 'SearchBar')[0].props.onChangeText({ nativeEvent: { text: 'Long' } }));
    const title = 'Lemon Garlic Chicken with Crispy Potatoes for a Weekend Gathering with Friends and Neighbors';
    const label = r.container.queryAll(n => n.type === 'Text' && n.props.children === title)[0];
    expect(label.props.numberOfLines).toBeUndefined();
    await act(async () => r.container.queryAll(n => n.props.accessibilityLabel === title)[0].props.onPress());
    expect(state.push).toHaveBeenCalledWith('/recipe/recipe-a');
  } finally { await act(async () => r.unmount()); }
});
