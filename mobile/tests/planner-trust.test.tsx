const routeMocks = vi.hoisted(() => ({ params: {} as Record<string, string>, headerHeight: 104, scrollTo: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { previewMealPlanGroceries: vi.fn() } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'request-id' }));
const reviewMocks = vi.hoisted(() => ({ session: 'session-a', state: {} as any, query: {} as any, update: vi.fn(async () => ({})), add: vi.fn(async (_input: any) => ({ items_added: 2, items_missing_amount: 1 })) }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: any) => { reviewMocks.query = options; return reviewMocks.state; } }));
import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScreenDockHeight } from '@/lib/bottomOverlay';

import type { MealPlanEntry } from '@/types/recipe';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const screen = vi.hoisted(() => ({ width: 402, fontScale: 1 }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
  useWindowDimensions: () => ({ width: screen.width, height: 874, fontScale: screen.fontScale, scale: 3 }),
  ActivityIndicator: 'ActivityIndicator',
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Modal: (props: any) => props.visible ? React.createElement('Modal', props, props.children) : null,
  TextInput: 'TextInput',
  Alert: { alert: vi.fn() },
  Dimensions: { get: () => ({ width: 390 }) },
  Image: 'Image',
  RefreshControl: 'RefreshControl',
  ScrollView: React.forwardRef((props: any, ref) => { React.useImperativeHandle(ref, () => ({ scrollTo: routeMocks.scrollTo })); return React.createElement('ScrollView', props, props.children); }),
  StyleSheet: { create: (styles: unknown) => styles },
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('expo-router/react-navigation', () => ({ useHeaderHeight: () => routeMocks.headerHeight }));
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => (() => void) | void) => React.useEffect(effect, [effect]),
  useLocalSearchParams: () => routeMocks.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: reviewMocks.session, sessionId: reviewMocks.session }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', LIST_HEADER_TEXT_SCALE: 2, PINNED_TEXT_SCALE: 1.6, TextScaleContext: (await import('react')).createContext(1),
  IconButton: 'IconButton',
  Button: 'Button',
  Text: 'Text',
  View: 'View',
  useColors: () => ({
    card: '#fff', cardBorder: '#ddd', text: '#111', textMuted: '#666',
    tint: '#5DD3B6', onTint: '#00261F', success: '#30D158', onSuccess: '#00261F', warning: '#8a5a00',
  }),
}));
vi.mock('@/components/SignInBanner', () => ({ SignInBanner: 'SignInBanner' }));
vi.mock('@/components/Animated', () => ({
  AnimatedListItem: 'AnimatedListItem',
  ScalePressable: 'ScalePressable',
}));
vi.mock('@/components/RecipePickerModal', () => ({ default: 'RecipePickerModal' }));
vi.mock('@/components/PlannerRecipeHandoffCard', () => ({
  PlannerRecipeHandoffCard: 'PlannerRecipeHandoffCard',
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
vi.mock('@/hooks/useMealPlan', () => ({
  mealPlanKeys: { review: (week: string) => ['meal-plans', 'grocery-review', week] },
  formatDateForApi: vi.fn(), formatDayLabel: vi.fn(), formatFullDayLabel: vi.fn(),
  getWeekEnd: vi.fn(), getWeekStart: vi.fn(), isToday: vi.fn(), parseDateFromApi: vi.fn(),
  useUpdateMeal: () => ({ isPending: false, mutateAsync: reviewMocks.update }),
  useAddMeal: vi.fn(), useAddPlanToGrocery: vi.fn(), useDeleteMeal: vi.fn(),
  useMealPlanWeek: vi.fn(),
}));
vi.mock('@/hooks/useRecipes', () => ({ useRecipe: vi.fn() }));
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32, underHeader: 16 },
  fontFamily: { semibold: 'System' },
  fontSize: { xs: 12, sm: 14, md: 16, lg: 18, xl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { full: 999, sm: 8, md: 12, lg: 16 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
}));
vi.mock('@/utils/haptics', () => ({
  haptics: {}, lightHaptic: vi.fn(), successHaptic: vi.fn(),
}));
vi.mock('@/lib/plannerNavigation', () => ({
  buildMealPlanEntry: vi.fn(), parsePlannerDateParam: vi.fn(),
  parsePlannerRecipeParam: vi.fn(),
}));
vi.mock('@/lib/routes', () => ({ appRoutes: {} }));

import { Alert } from 'react-native';
import PlannerScreen, { MealSlot } from '../app/(tabs)/planner';
import * as planHooks from '@/hooks/useMealPlan';
import { useRecipe } from '@/hooks/useRecipes';
import { scrollTabToTop } from '@/lib/tabScrollToTop';
import { getToast, hideToast } from '@/lib/toast';
import { CaptureAccountChangedError } from '@/lib/captureAccount';

function groceryReview(): any {
  return { list_id: 'household-a', preview_token: 'review-token', items_added: 2, items_missing_amount: 1, items_unscaled: 0, recipes_processed: 1,
    items: [{ name: 'Rice', quantity: '3', unit: 'cup', recipe_title: 'Chicken Kelaguen', unscaled: false }, { name: 'Water', quantity: '1', unit: 'cup', recipe_title: 'Chicken Kelaguen', unscaled: false }],
    lines: [
      { name: 'Rice', quantity: '3', unit: 'cup', missing: 0, apart: [], at_home: false, items: [0], sources: [{ recipe_id: 'recipe-1', recipe_title: 'Chicken Kelaguen', meals: 1 }] },
      { name: 'Water', quantity: '1', unit: 'cup', missing: 0, apart: [], at_home: true, items: [1], sources: [{ recipe_id: 'recipe-1', recipe_title: 'Chicken Kelaguen', meals: 1 }] },
    ],
    on_list: [] };
}

const flatStyle = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

function localDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const colors = {
  card: '#fff', cardBorder: '#ddd', text: '#111', textMuted: '#666',
  tint: '#5DD3B6', onTint: '#00261F', success: '#30D158', onSuccess: '#00261F', warning: '#8a5a00',
} as any;

function entry(
  reviewState: 'needs_review' | 'source_incomplete' | 'ready' | undefined,
): MealPlanEntry {
  return {
    id: 'entry-1',
    date: '2026-09-06',
    meal_type: 'dinner',
    recipe_id: 'recipe-1',
    recipe_title: 'Chicken Kelaguen',
    recipe_thumbnail: null,
    notes: null,
    servings: null,
    recipe_review_state: reviewState,
    created_at: '2026-09-06T00:00:00Z',
  };
}

async function renderMeal(reviewState: 'needs_review' | 'source_incomplete' | 'ready' | undefined) {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => {
    renderer.render(React.createElement(MealSlot, {
      mealType: { type: 'dinner', icon: 'restaurant-outline', label: 'Dinner' },
      entries: [entry(reviewState)],
      colors,
      onAdd: vi.fn(),
      onChange: vi.fn(),
      onViewRecipe: vi.fn(),
      isAdding: false,
      isAddDisabled: false,
    }));
  });
  return renderer;
}

describe('planner meal readiness', () => {
  it.each([
    ['needs_review', 'Recipe needs review'],
    ['source_incomplete', 'Recipe needs source details'],
  ] as const)('keeps %s warnings on the detail screen', async (state, label) => {
    const renderer = await renderMeal(state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === label,
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each(['ready', undefined] as const)('hides a badge for %s recipes', async (state) => {
    const renderer = await renderMeal(state);
    try {
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel?.startsWith('Recipe needs'),
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});

describe('planner loading recovery', () => {
  const refetch = vi.fn();
  beforeEach(() => {
    // 04:30 in Guam: the UTC date is still the previous day.
    vi.useFakeTimers({ now: new Date('2026-10-31T18:30:00Z'), toFake: ['Date'] });
    routeMocks.params = {}; routeMocks.headerHeight = 104; routeMocks.scrollTo.mockClear();
    refetch.mockReset().mockResolvedValue({});
    vi.mocked(planHooks.getWeekStart).mockImplementation((date) => date);
    vi.mocked(planHooks.getWeekEnd).mockImplementation((date) => date);
    vi.mocked(planHooks.formatDateForApi).mockImplementation(localDate);
    vi.mocked(planHooks.formatDayLabel).mockReturnValue({ day: 'Wed', number: '14' });
    vi.mocked(planHooks.formatFullDayLabel).mockReturnValue('Wednesday, Oct 14');
    vi.mocked(useRecipe).mockReturnValue({} as any);
    for (const hook of [planHooks.useAddMeal, planHooks.useDeleteMeal, planHooks.useAddPlanToGrocery]) {
      vi.mocked(hook).mockReturnValue({ isPending: false } as any);
    }
  });

  afterEach(() => vi.useRealTimers());

  it('starts the week one under-header gap below the large title (UI-08)', async () => {
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      const scroll = root.container.queryAll(node => node.type === 'ScrollView' && !!node.props.onScrollBeginDrag)[0];
      expect(flatStyle(scroll.props.contentContainerStyle).paddingTop).toBe(16);
    } finally { await act(async () => root.unmount()); }
  });

  it('says so when a meal couldn’t be removed, and tries again on request', async () => {
    const mutateAsync = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    vi.mocked(planHooks.useDeleteMeal).mockReturnValue({ isPending: false, mutateAsync } as any);
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date: localDate(new Date()), dinner: [entry('ready')] }] }, refetch } as any);
    const alert = vi.mocked(Alert.alert), root = createRoot({ textComponentTypes: ['Text'] });
    alert.mockClear();
    try {
      await act(async () => root.render(<PlannerScreen />));
      await act(async () => root.container.queryAll(node => node.props.accessibilityLabel === 'Change or remove Chicken Kelaguen, Dinner')[0].props.onPress());
      await act(async () => root.container.queryAll(node => node.props.accessibilityLabel === 'Remove Chicken Kelaguen from your plan')[0].props.onPress());
      expect(alert.mock.calls[0][0]).toBe('Couldn’t remove this meal');
      await act(async () => alert.mock.calls[0][2]!.find(one => one.text === 'Try again')!.onPress!());
      expect(mutateAsync.mock.calls).toEqual([['entry-1'], ['entry-1']]);
      expect(alert).toHaveBeenCalledOnce();
    } finally { await act(async () => root.unmount()); }
  });

  it('leaves an untouched Plan alone and re-taps back to the expanded large title after dragging', async () => {
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      const scroll = root.container.queryAll(node => node.type === 'ScrollView' && !!node.props.onScrollBeginDrag)[0];
      expect(scroll.props.scrollToOverflowEnabled).toBe(true);
      scrollTabToTop('planner');
      expect(routeMocks.scrollTo).not.toHaveBeenCalled();
      for (const y of [-156, 640]) {
        await act(async () => scroll.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y } } }));
      }
      scrollTabToTop('planner');
      expect(routeMocks.scrollTo).toHaveBeenCalledExactlyOnceWith({ y: -156, animated: true });
    } finally { await act(async () => root.unmount()); }
  });

  it('scrolls to another requested day in the same week using its recorded layout', async () => {
    const start = new Date('2026-10-26T12:00:00Z');
    vi.mocked(planHooks.getWeekStart).mockReturnValue(start);
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    const { parsePlannerDateParam } = await import('@/lib/plannerNavigation');
    vi.mocked(parsePlannerDateParam).mockImplementation(value => value ? new Date(`${value}T12:00:00Z`) : null);
    routeMocks.params = { date: '2026-10-26' };
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      const scrollContainer = root.container.queryAll(node => node.type === 'ScrollView' && !!node.props.onScrollBeginDrag)[0];
      expect(scrollContainer.props.contentInsetAdjustmentBehavior).toBe('automatic');
      expect(scrollContainer.props.scrollToOverflowEnabled).toBe(true);
      const days = root.container.queryAll(node => node.type === 'View' && !!node.props.onLayout && node.props.nativeID !== 'plan-dock');
      expect(days).toHaveLength(7);
      await act(async () => days.forEach((day, index) => day.props.onLayout({ nativeEvent: { layout: { y: 100 + index * 200 } } })));
      expect(routeMocks.scrollTo).toHaveBeenCalledWith({ y: -104, animated: false });
      routeMocks.scrollTo.mockClear();
      routeMocks.params = { date: '2026-10-28' };
      await act(async () => root.render(<PlannerScreen />));
      expect(routeMocks.scrollTo).toHaveBeenCalledWith({ y: 396, animated: false });
      await act(async () => {
        scrollContainer.props.onLayout({ nativeEvent: { layout: { height: 800 } } });
        scrollContainer.props.onContentSizeChange(402, 1000);
      });
      expect(routeMocks.scrollTo).toHaveBeenLastCalledWith({ y: 200, animated: false });
      await act(async () => scrollContainer.props.onContentSizeChange(402, 2000));
      routeMocks.headerHeight = 156;
      await act(async () => root.render(<PlannerScreen />));
      expect(routeMocks.scrollTo).toHaveBeenLastCalledWith({ y: 344, animated: false });
      const scroll = root.container.queryAll(node => node.type === 'ScrollView' && !!node.props.onScrollBeginDrag)[0];
      await act(async () => scroll.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 344 } } }));
      routeMocks.scrollTo.mockClear();
      routeMocks.headerHeight = 104;
      await act(async () => root.render(<PlannerScreen />));
      expect(routeMocks.scrollTo).not.toHaveBeenCalled();
      routeMocks.params = { date: '2026-10-27' };
      await act(async () => root.render(<PlannerScreen />));
      await act(async () => scroll.props.onScrollToTop());
      routeMocks.scrollTo.mockClear();
      await act(async () => scrollContainer.props.onContentSizeChange(402, 2100));
      expect(routeMocks.scrollTo).not.toHaveBeenCalled();
    } finally { routeMocks.params = {}; vi.mocked(parsePlannerDateParam).mockReset(); await act(async () => root.unmount()); }
  });

  it('focuses Today after the initial week finishes loading', async () => {
    const start = new Date('2026-10-26T12:00:00Z');
    vi.mocked(planHooks.getWeekStart).mockReturnValue(start);
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: undefined, isLoading: true, refetch } as any);
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, isLoading: false, refetch } as any);
      await act(async () => root.render(<PlannerScreen />));
      const days = root.container.queryAll(node => node.type === 'View' && !!node.props.onLayout && node.props.nativeID !== 'plan-dock');
      await act(async () => days.forEach((day, index) => day.props.onLayout({ nativeEvent: { layout: { y: 100 + index * 200 } } })));
      routeMocks.scrollTo.mockClear();
      const today = root.container.queryAll(node => node.type === 'TouchableOpacity' && node.props.accessibilityLabel?.endsWith('Go to today'))[0];
      await act(async () => today.props.onPress());
      expect(routeMocks.scrollTo).toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });

  it('opens this week on today, with the days already gone behind one row', async () => {
    vi.setSystemTime(new Date(2026, 10, 1, 9)); // Sunday
    const start = new Date(2026, 9, 26);
    vi.mocked(planHooks.getWeekStart).mockReturnValue(start);
    const meal = { ...entry('ready'), date: '2026-10-26' };
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date: '2026-10-26', dinner: [meal] }] }, refetch } as any);
    const root = createRoot({ textComponentTypes: ['Text'] });
    const dayCount = () => root.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add meal for ')).length;
    try {
      await act(async () => root.render(<PlannerScreen />));
      expect(dayCount()).toBe(1);
      const row = root.container.queryAll(node => node.props.accessibilityState?.expanded !== undefined)[0];
      expect(row.props.accessibilityState.expanded).toBe(false);
      expect(JSON.stringify(row.toJSON())).toContain(' · 1 meal');
      expect(row.props.accessibilityLabel).toBe('Earlier this week, 1 meal');
      // One line each over the days, so at the largest text a day still starts on the first screen.
      const week = root.container.queryAll(node => node.type === 'Text' && node.props.children === 'This week')[0];
      expect(week.props).toMatchObject({ numberOfLines: 1, maxFontSizeMultiplier: 2 });
      // One day left and nothing planned on it: nothing to shop for, and it says so.
      const bar = root.container.queryAll(node => node.props.accessibilityLabel === 'No meals to shop for, today')[0];
      expect(bar.props.disabled).toBe(true);
      await act(async () => row.props.onPress());
      expect(dayCount()).toBe(7);
      const today = root.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Go to today'))[0];
      await act(async () => today.props.onPress());
      expect(dayCount()).toBe(1);
    } finally { await act(async () => root.unmount()); }
  });

  it('adds a picked recipe to the chosen day instead of a previously focused day', async () => {
    const start = new Date('2026-11-02T12:00:00Z');
    vi.mocked(planHooks.getWeekStart).mockReturnValue(start);
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    const add = vi.fn().mockResolvedValue({});
    vi.mocked(planHooks.useAddMeal).mockReturnValue({ isPending: false, mutateAsync: add } as any);
    const { buildMealPlanEntry } = await import('@/lib/plannerNavigation');
    vi.mocked(buildMealPlanEntry).mockImplementation((recipe, date, type) => ({ recipe_id: recipe.id, date, meal_type: type }) as any);
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      const dinners = root.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add meal for '));
      expect(dinners).toHaveLength(7);
      await act(async () => dinners[1].props.onPress());
      const { ActionSheetIOS } = await import('react-native');
      const [options, choose] = vi.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
      await act(async () => choose(options.options.indexOf('Dinner')));
      const picker = root.container.queryAll(node => node.type === 'RecipePickerModal')[0];
      await act(async () => picker.props.onSelect({ id: 'picked-recipe', title: 'Rice' }));
      const date = planHooks.formatDateForApi(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1));
      expect(add).toHaveBeenCalledWith({ recipe_id: 'picked-recipe', date, meal_type: 'dinner' });
    } finally { await act(async () => root.unmount()); }
  });

  it('adds a picked recipe once when it’s tapped twice, and says nothing after the account changes', async () => {
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    let fail!: (error: Error) => void;
    const add = vi.fn(() => new Promise((_resolve, reject) => { fail = reject; }));
    vi.mocked(planHooks.useAddMeal).mockReturnValue({ isPending: false, mutateAsync: add } as any);
    vi.mocked(Alert.alert).mockClear();
    const root = createRoot();
    try {
      await act(async () => root.render(<PlannerScreen />));
      const picker = root.container.queryAll(node => node.type === 'RecipePickerModal')[0];
      const pick = () => picker.props.onSelect({ id: 'picked-recipe', title: 'Rice' });
      await act(async () => { pick(); pick(); });
      expect(add).toHaveBeenCalledOnce();
      await act(async () => fail(new CaptureAccountChangedError()));
      expect(Alert.alert).not.toHaveBeenCalled();
      await act(async () => pick());
      await act(async () => fail(new Error('offline')));
      expect(Alert.alert).toHaveBeenCalledExactlyOnceWith('Couldn’t add to meal plan', expect.any(String));
    } finally { await act(async () => root.unmount()); }
  });

  it.each([[402, 1, 'Ask'], [320, 1, undefined], [375, 1.6, undefined], [320, 3.57, undefined]])('keeps the shopping days whole beside Ask (%s wide, text at %s)', async (width, fontScale, word) => {
    Object.assign(screen, { width, fontScale });
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date: localDate(new Date()), dinner: [entry('ready')] }] }, refetch } as any);
    const root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => root.render(<PlannerScreen />));
      const named = (label: string) => root.container.queryAll(node => String(node.props.accessibilityLabel ?? '').startsWith(label))[0];
      expect(named('Ask Håfa').queryAll(node => node.type === 'Text')[0]?.props.children).toBe(word);
      const groceries = named('Add groceries');
      expect(groceries.queryAll(node => node.type === 'Ionicons')).toHaveLength(word ? 1 : 0);
      expect(groceries.queryAll(node => node.type === 'Text')[0].props).toMatchObject({ numberOfLines: 2, adjustsFontSizeToFit: true });
    } finally { await act(async () => root.unmount()); Object.assign(screen, { width: 402, fontScale: 1 }); }
  });

  it('keeps week grocery text, cart and pending indicator readable on the dark tint fill', async () => {
    const meal = entry('ready');
    const date = localDate(new Date());
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date, dinner: [meal] }] }, refetch } as any);
    const root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => root.render(<PlannerScreen />));
      let button = root.container.queryAll(n => n.props.accessibilityLabel?.startsWith('Add groceries'))[0];
      const label = button.queryAll(n => n.type === 'Text')[0];
      expect(Object.assign({}, ...[label.props.style].flat(Infinity)).color).toBe('#00261F');
      expect(button.queryAll(n => n.type === 'Ionicons')[0].props.color).toBe('#00261F');
      vi.mocked(planHooks.useAddPlanToGrocery).mockReturnValue({ isPending: true } as any);
      await act(async () => root.render(<PlannerScreen />));
      button = root.container.queryAll(n => n.props.accessibilityLabel?.startsWith('Add groceries'))[0];
      expect(button.queryAll(n => n.type === 'ActivityIndicator')[0].props.color).toBe('#00261F');
    } finally { await act(async () => root.unmount()); }
  });

  it('shows a retry instead of empty meal slots after initial load fails', async () => {
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ isError: true, refetch } as any);
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      expect(renderer.container.queryAll((node) => node.props.children === 'Couldn’t load your meal plan')).toHaveLength(1);
      expect(renderer.container.queryAll((node) => node.props.accessibilityLabel === 'Add Dinner')).toHaveLength(0);
      await act(async () => renderer.container.queryAll((node) => node.props.title === 'Try again')[0].props.onPress());
      expect(refetch).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('persists edited entry servings only after the entry form Save', async () => {
    const meal = entry('ready');
    const date = localDate(new Date());
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date, dinner: [meal] }] }, refetch } as any);
    reviewMocks.update.mockClear();
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Edit servings for Chicken Kelaguen'))[0].props.onPress());
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel === 'Planned servings')[0].props.onChangeText('6'));
      expect(reviewMocks.update).not.toHaveBeenCalled();
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Save changes')[0].props.onPress());
      expect(reviewMocks.update).toHaveBeenCalledWith({ entryId: meal.id, update: { planned_servings: 6 } });
    } finally { await act(async () => renderer.unmount()); }
  });

  async function openMeal() {
    const meal = entry('ready');
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date: localDate(new Date()), dinner: [meal] }] }, refetch } as any);
    vi.mocked(planHooks.formatFullDayLabel).mockReturnValue('Sunday, Nov 1');
    reviewMocks.update.mockClear(); vi.mocked(Alert.alert).mockClear(); hideToast();
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => renderer.render(<PlannerScreen />));
    const sheet = () => renderer.container.queryAll(node => node.type === 'Modal' && node.props.presentationStyle === 'pageSheet' && node.queryAll(one => one.props.title === 'Save changes').length > 0);
    await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Edit servings for Chicken Kelaguen'))[0].props.onPress());
    const press = (find: (props: any) => boolean) => act(async () => renderer.container.queryAll(node => find(node.props))[0].props.onPress());
    return { meal, renderer, sheet, press };
  }

  it('moves a meal once however often Save is tapped, then says where it went', async () => {
    const { meal, renderer, sheet, press } = await openMeal();
    let finish = (_value: object) => {};
    reviewMocks.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    try {
      await press(props => props.accessibilityRole === 'radio' && props.accessibilityLabel === 'Lunch');
      const save = renderer.container.queryAll(node => node.props.title === 'Save changes')[0];
      await act(async () => { save.props.onPress(); save.props.onPress(); });
      expect(reviewMocks.update).toHaveBeenCalledOnce();
      expect(reviewMocks.update).toHaveBeenCalledWith({ entryId: meal.id, update: { meal_type: 'lunch' } });
      expect(sheet()).toHaveLength(1);
      await act(async () => finish({}));
      expect(sheet()).toHaveLength(0);
      expect(getToast()?.message).toBe('Moved to Sunday, Nov 1, lunch');
    } finally { await act(async () => renderer.unmount()); hideToast(); }
  });

  it('keeps the meal open with what was chosen when a move fails, and can be tried again', async () => {
    const { renderer, sheet, press } = await openMeal();
    reviewMocks.update.mockRejectedValueOnce(new Error('offline'));
    try {
      await press(props => props.accessibilityRole === 'radio' && props.accessibilityLabel === 'Lunch');
      await press(props => props.title === 'Save changes');
      expect(Alert.alert).toHaveBeenCalledWith('Couldn’t change this meal', expect.stringContaining('wasn’t changed'));
      expect(sheet()).toHaveLength(1);
      expect(getToast()).toBeNull();
      await press(props => props.title === 'Save changes');
      expect(reviewMocks.update).toHaveBeenCalledTimes(2);
      expect(sheet()).toHaveLength(0);
    } finally { await act(async () => renderer.unmount()); hideToast(); }
  });

  it('reviews week totals and missing amounts before sending a replay-safe addition', async () => {
    const meal = entry('ready');
    const date = localDate(new Date());
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date, dinner: [meal] }] }, refetch } as any);
    vi.mocked(planHooks.useAddPlanToGrocery).mockReturnValue({ mutateAsync: reviewMocks.add } as any);
    reviewMocks.state = { data: groceryReview() };
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      expect(reviewMocks.add).not.toHaveBeenCalled();
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add groceries'))[0].props.onPress());
      expect(reviewMocks.add).not.toHaveBeenCalled();
      expect(renderer.container.queryAll(node => node.props.title === 'Add 1 item')).toHaveLength(1);
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Add 1 item')[0].props.onPress());
      expect(reviewMocks.add).toHaveBeenCalledWith(expect.objectContaining({ review: expect.objectContaining({ list_id: 'household-a', preview_token: 'review-token', mutation_id: 'request-id', skip: [1], only_missing: true }) }));
    } finally { reviewMocks.state = {}; await act(async () => renderer.unmount()); }
  });
  it('lifts what floats above its bar only while Plan is on screen', async () => {
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [] }, refetch } as any);
    const height: number[] = [];
    const Probe = () => { height.push(useScreenDockHeight()); return null; };
    const root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => root.render(<><PlannerScreen /><Probe /></>));
    const dock = root.container.queryAll(node => node.props.nativeID === 'plan-dock')[0];
    await act(async () => dock.props.onLayout({ nativeEvent: { layout: { height: 68 } } }));
    expect(height.at(-1)).toBe(68);
    await act(async () => root.render(<><Probe /></>));
    expect(height.at(-1)).toBe(0);
    await act(async () => root.unmount());
  });
  it('moves to the new week instead of reviewing one that ended while Plan stayed open', async () => {
    vi.setSystemTime(new Date(2026, 10, 1, 23, 59)); // Sunday night
    vi.mocked(planHooks.getWeekStart).mockImplementation(date => new Date(date.getFullYear(), date.getMonth(), date.getDate() - (date.getDay() + 6) % 7));
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date: '2026-11-01', dinner: [{ ...entry('ready'), date: '2026-11-01' }] }] }, refetch } as any);
    const root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => root.render(<PlannerScreen />));
      const bar = root.container.queryAll(node => node.props.accessibilityLabel === 'Add groceries, today')[0];
      vi.setSystemTime(new Date(2026, 10, 2, 0, 1));
      await act(async () => bar.props.onPress());
      expect(root.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
      expect(vi.mocked(planHooks.useMealPlanWeek).mock.calls.at(-1)![0]).toBe('2026-11-02');
    } finally { await act(async () => root.unmount()); }
  });
  it('lets an addition that lost its connection be finished from another week', async () => {
    reviewMocks.add.mockClear();
    reviewMocks.add.mockRejectedValueOnce(new Error('Network Error'));
    vi.setSystemTime(new Date(2026, 9, 30, 9)); // Friday
    vi.mocked(planHooks.getWeekStart).mockReturnValue(new Date(2026, 9, 26));
    const meals = { data: { days: [{ date: '2026-10-31', dinner: [{ ...entry('ready'), date: '2026-10-31' }] }] }, refetch };
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue(meals as any);
    vi.mocked(planHooks.useAddPlanToGrocery).mockReturnValue({ mutateAsync: reviewMocks.add } as any);
    reviewMocks.state = { data: groceryReview() };
    const root = createRoot({ textComponentTypes: ['Text'] });
    const press = async (match: (node: any) => boolean) => act(async () => root.container.queryAll(match)[0].props.onPress());
    try {
      await act(async () => root.render(<PlannerScreen />));
      await press(node => node.props.accessibilityLabel === 'Add groceries, Friday to Sunday');
      expect(reviewMocks.query.queryKey).toContain('request-id');
      await press(node => node.props.title === 'Add 1 item');
      await press(node => node.props.title === 'Close');
      vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ ...meals, data: { days: [] } } as any);
      await press(node => node.props.accessibilityLabel === 'Previous week');
      await press(node => node.props.accessibilityLabel === 'Finish adding, Friday to Sunday');
      await press(node => node.props.title === 'Add 1 item');
      expect(reviewMocks.add.mock.calls[1][0]).toEqual(reviewMocks.add.mock.calls[0][0]);
      // Done: a week that has ended has nothing to shop for, so the grocery action goes away and only Ask stays in the bar.
      const dock = root.container.queryAll(node => node.props.nativeID === 'plan-dock');
      expect(dock).toHaveLength(1);
      expect(dock[0].queryAll(node => /^(Add groceries|Finish adding|No meals to shop for)/.test(String(node.props.accessibilityLabel ?? '')))).toHaveLength(0);
      expect(dock[0].queryAll(node => node.props.accessibilityLabel === 'Ask Håfa')).toHaveLength(1);
    } finally { reviewMocks.state = {}; await act(async () => root.unmount()); }
  });
  it('retains the exact reviewed request after a lost response and changed review data', async () => {
    reviewMocks.add.mockClear();
    const meal = entry('ready');
    reviewMocks.add.mockRejectedValueOnce(new Error('Network Error'));
    const date = localDate(new Date());
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date, dinner: [meal] }] }, refetch } as any);
    vi.mocked(planHooks.useAddPlanToGrocery).mockReturnValue({ mutateAsync: reviewMocks.add } as any);
    reviewMocks.state = { data: groceryReview() };
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      expect(reviewMocks.add).not.toHaveBeenCalled();
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add groceries'))[0].props.onPress());
      expect(reviewMocks.add).not.toHaveBeenCalled();
      expect(renderer.container.queryAll(node => node.props.title === 'Add 1 item')).toHaveLength(1);
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Add 1 item')[0].props.onPress());
      const first = reviewMocks.add.mock.calls.at(-1)![0];
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Close')[0].props.onPress());
      reviewMocks.state = { ...reviewMocks.state, data: { ...reviewMocks.state.data, list_id: 'household-b', preview_token: 'changed' } };
      await act(async () => renderer.render(React.createElement(PlannerScreen)));
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Finish adding'))[0].props.onPress());
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Add 1 item')[0].props.onPress());
      expect(reviewMocks.add.mock.calls.at(-1)![0]).toEqual(first);
      expect(reviewMocks.add).toHaveBeenCalledWith(expect.objectContaining({ review: expect.objectContaining({ list_id: 'household-a', preview_token: 'review-token', mutation_id: 'request-id', skip: [1] }) }));
    } finally { reviewMocks.state = {}; await act(async () => renderer.unmount()); }
  });
  it('clears an ambiguous review when the authenticated account changes', async () => {
    reviewMocks.add.mockClear();
    const meal = entry('ready');
    reviewMocks.add.mockRejectedValueOnce(new Error('Network Error'));
    const date = localDate(new Date());
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data: { days: [{ date, dinner: [meal] }] }, refetch } as any);
    vi.mocked(planHooks.useAddPlanToGrocery).mockReturnValue({ mutateAsync: reviewMocks.add } as any);
    reviewMocks.state = { data: groceryReview() };
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      expect(reviewMocks.add).not.toHaveBeenCalled();
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add groceries'))[0].props.onPress());
      expect(reviewMocks.add).not.toHaveBeenCalled();
      expect(renderer.container.queryAll(node => node.props.title === 'Add 1 item')).toHaveLength(1);
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Add 1 item')[0].props.onPress());
      const first = reviewMocks.add.mock.calls.at(-1)![0];
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Close')[0].props.onPress());
      reviewMocks.session = 'session-b';
      reviewMocks.state = { ...reviewMocks.state, data: { ...reviewMocks.state.data, list_id: 'household-b', preview_token: 'changed' } };
      await act(async () => renderer.render(React.createElement(PlannerScreen)));
      await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.startsWith('Add groceries'))[0].props.onPress());
      await act(async () => renderer.container.queryAll(node => node.props.title === 'Add 1 item')[0].props.onPress());
      expect(reviewMocks.add.mock.calls.at(-1)![0]).not.toEqual(first);
      expect(reviewMocks.add.mock.calls.at(-1)![0].review.list_id).toBe('household-b');
      expect(reviewMocks.add).toHaveBeenCalledWith(expect.objectContaining({ review: expect.objectContaining({ list_id: 'household-a', preview_token: 'review-token', mutation_id: 'request-id', skip: [1] }) }));
    } finally { reviewMocks.session = 'session-a'; reviewMocks.state = {}; await act(async () => renderer.unmount()); }
  });

  it('keeps cached meals visible after a refresh error and clears the warning on success', async () => {
    const meal = entry('ready');
    const date = localDate(new Date());
    const data = { days: [{ date, dinner: [meal] }] };
    vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data, isError: true, refetch } as any);
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<PlannerScreen />));
      expect(renderer.container.queryAll((node) => node.props.children === 'Chicken Kelaguen')).toHaveLength(1);
      expect(renderer.container.queryAll((node) => node.props.children === 'Couldn’t refresh your meal plan')).toHaveLength(1);
      vi.mocked(planHooks.useMealPlanWeek).mockReturnValue({ data, isError: false, refetch } as any);
      await act(async () => renderer.render(<PlannerScreen />));
      expect(renderer.container.queryAll((node) => node.props.children === 'Couldn’t refresh your meal plan')).toHaveLength(0);
    } finally { await act(async () => renderer.unmount()); }
  });
});

it('makes planned servings editable on an entry', async () => {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  const selected = { ...entry('ready'), planned_servings: 8 };
  const onEdit = vi.fn();
  try {
    await act(async () => renderer.render(<MealSlot mealType={{ type: 'dinner', label: 'Dinner', icon: 'restaurant-outline' }}
      entries={[selected]} colors={colors} onAdd={vi.fn()} onChange={onEdit} onViewRecipe={vi.fn()}
      isAdding={false} isAddDisabled={false} />));
    await act(async () => renderer.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Edit servings for Chicken Kelaguen'))[0].props.onPress());
    expect(onEdit).toHaveBeenCalledWith(selected);
    expect(renderer.container.queryAll(node => node.props.children === 'Serves 8')).toHaveLength(1);
  } finally { await act(async () => renderer.unmount()); }
});


it.each([
  [402, 1, '4', true], [402, 1, '12 pieces, about 3 each', false], [320, 1, '4', false], [402, 1.6, '4', false],
])('puts servings beside the title only where both fit (width %i, text %f, "%s")', async (width, fontScale, servings, beside) => {
  Object.assign(screen, { width, fontScale });
  const root = createRoot();
  try {
    await act(async () => root.render(<MealSlot mealType={{ type: 'dinner', label: 'Dinner', icon: 'restaurant-outline' }}
      entries={[{ ...entry('ready'), planned_servings: null, servings }]} colors={colors} onAdd={vi.fn()} onChange={vi.fn()} onViewRecipe={vi.fn()}
      isAdding={false} isAddDisabled={false} />));
    const title = root.container.queryAll(node => node.props.accessibilityLabel === 'Open Chicken Kelaguen, Dinner')[0];
    expect(title.parent!.props.style?.flexDirection).toBe(beside ? 'row' : undefined);
    // At the largest sizes the title takes the photo's width too.
    expect(root.container.queryAll(node => node.props.accessibilityLabel === 'Chicken Kelaguen photo').length > 0).toBe(fontScale < 1.6);
    expect(root.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Edit servings for Chicken Kelaguen'))).toHaveLength(1);
  } finally { await act(async () => root.unmount()); Object.assign(screen, { width: 402, fontScale: 1 }); }
});

it('gives the recipe title its own 44pt target, separate from changing it', async () => {
  const root = createRoot();
  const onView = vi.fn(), onChange = vi.fn();
  const meal = entry('ready');
  try {
    await act(async () => root.render(<MealSlot mealType={{ type: 'dinner', label: 'Dinner', icon: 'restaurant-outline' }}
      entries={[meal]} colors={colors} onAdd={vi.fn()} onChange={onChange} onViewRecipe={onView}
      isAdding={false} isAddDisabled={false} />));
    const title = root.container.queryAll(node => node.props.accessibilityLabel === 'Open Chicken Kelaguen, Dinner')[0];
    expect(title.props.style[0].minHeight).toBeGreaterThanOrEqual(44);
    await act(async () => title.props.onPress());
    expect(onView).toHaveBeenCalledWith(meal);
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => root.container.queryAll(node => node.props.accessibilityLabel?.endsWith('Edit servings for Chicken Kelaguen'))[0].props.onPress());
    await act(async () => root.container.queryAll(node => node.props.accessibilityLabel === 'Change or remove Chicken Kelaguen, Dinner')[0].props.onPress());
    expect(onChange.mock.calls).toEqual([[meal], [meal]]);
    expect(onView).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});
