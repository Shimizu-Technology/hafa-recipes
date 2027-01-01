vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/OfflineRecipeControl', () => ({ OfflineRecipeControl: () => null }));
vi.mock('@react-native-async-storage/async-storage', () => { const values = new Map<string, string>(); return { default: {
 getItem: async (key: string) => values.get(key) ?? null, setItem: async (key: string, value: string) => { values.set(key, value); },
 getAllKeys: async () => [...values.keys()], multiRemove: async (keys: string[]) => keys.forEach(key => values.delete(key)),
} }; });
import Colors from '../constants/Colors';
import { offlineRecipes } from '../lib/offlineRecipes';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ toggle: vi.fn(), components: null as any, deleteNote: vi.fn(), userId: 'owner' as string | null, tags: [] as string[], times: {} as Record<string, string>, isPublic: false, moderationStatus: null as string | null, isOwner: true, saved: false, savedLoading: false, saveBusy: false, save: vi.fn(), unsave: vi.fn(), unavailable: false, revision: 1, servings: null as number | null, scaled: 1, theme: 'dark' as 'light' | 'dark', activeTab: 'ingredients', totalEstimatedCost: 12, nutrition: undefined as any, push: vi.fn(), dismissTo: vi.fn(), sharedCopy: null as null | { sharedBy: string | null }, setStringAsync: vi.fn().mockResolvedValue(true) }));
function host(name: string) { return (props: any) => React.createElement(name, props, props.children); }
vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
  StyleSheet: { create: (value: any) => value }, Platform: { OS: 'ios' },
  ScrollView: host('ScrollView'), TouchableOpacity: host('TouchableOpacity'),
  View: host('View'), ActivityIndicator: host('ActivityIndicator'), Modal: host('Modal'),
  KeyboardAvoidingView: host('KeyboardAvoidingView'), Pressable: host('Pressable'),
  Alert: { alert: vi.fn() }, Share: {}, ActionSheetIOS: {}, Keyboard: {},
}));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ id: 'recipe-id' }),
  useRouter: () => ({ push: m.push, dismissTo: m.dismissTo }), Stack: { Screen: () => null } }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: m.userId, isLoaded: true }), useUser: () => ({ user: {} }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: host('Icon') }));
vi.mock('@/components/OfflineRecipeControl', () => ({ OfflineRecipeControl: () => null }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),  Button: host('Button'), Text: host('Text'), View: host('View'), Card: host('Card'), Chip: host('Chip'), Divider: host('Divider'), useColors: () => Colors[m.theme] }));
vi.mock('@/components/AllTickedNote', () => ({ AllTickedNote: () => null }));
vi.mock('@/components/NutritionPanel', () => ({ NutritionPanel: host('NutritionPanel') }));
vi.mock('@/components/RecipeDetailsReview', () => ({ RecipeDetailsReview: () => null }));
vi.mock('@/components/AddIngredientsModal', () => ({ default: () => null }));
vi.mock('@/components/RecipeChatModal', () => ({ default: host('RecipeChatModal') }));
vi.mock('@/components/AssistantFloatingButton', () => ({ AskHafaPill: host('AskHafaPill') }));
vi.mock('@/components/AddToCollectionModal', () => ({ default: () => null }));
vi.mock('@/components/RecipeOrganizer', () => ({ RecipeOrganizer: host('RecipeOrganizer') }));
vi.mock('@/components/RecipeHero', () => ({ RecipeHero: () => null }));
vi.mock('@/components/RecipeDetailChrome', () => ({
  RecipeDetailScroll: (props: any) => React.createElement('RecipeDetailScroll', props, props.hero, props.children, props.floating?.(false), props.dock),
  RecipeDetailFrame: host('RecipeDetailFrame'),
}));
vi.mock('@/components/RecipeCookBar', () => ({ RecipeCookBar: host('RecipeCookBar') }));
vi.mock('@/components/RecipeDetailPreview', () => ({ RecipeDetailPreview: () => null }));
vi.mock('@/components/VersionHistoryModal', () => ({ default: () => null }));
vi.mock('@/components/SafetyActionModal', () => ({ SafetyActionModal: () => null }));
vi.mock('@/components/ShareRecipeSheet', () => ({ ShareRecipeSheet: () => null }));
vi.mock('@/components/Skeleton', () => ({ SkeletonSimilarRecipes: () => null }));
vi.mock('@/components/RecipeThumbnail', () => ({ RecipeThumbnail: () => null }));
vi.mock('@/hooks/useNutritionRefresh', () => ({ useNutritionRefresh: () => ({}) }));
vi.mock('@/hooks/useRecipeTabScroll', () => ({ useRecipeTabScroll: () => ({ activeTab: m.activeTab, scrollRef: { current: null } }) }));
vi.mock('@/hooks/useTextSize', () => ({ useTextSize: () => ({ scaleFontSize: (value: number) => value }) }));
vi.mock('@/hooks/useScaledServings', () => ({ useScaledServings: () => ({ currentServings: m.scaled, scaleFactor: m.servings ? m.scaled / m.servings : 1, isScaled: !!m.servings && m.scaled !== m.servings }), scaleQuantity: (value: unknown) => value, scaleIngredient: (value: unknown) => value }));
vi.mock('@/hooks/useRecipeDeletion', () => ({ useRecipeDeletion: () => vi.fn() }));
vi.mock('@/hooks/useGrocery', () => ({ useAddFromRecipe: () => ({}) }));
vi.mock('@/hooks/useCollections', () => ({ useCollections: () => ({ data: [] }), useRecipeCollections: () => ({ data: [] }) }));
vi.mock('@/hooks/useMealPlan', () => ({ useRecipeMealPlanEntries: () => ({ data: [] }) }));
vi.mock('@/hooks/usePublishingDisclosure', () => ({ usePublishingDisclosure: () => ({}) }));
vi.mock('@/hooks/useCommunitySafety', () => ({ useBlockContributor: () => ({}), useCreateSafetyAppeal: () => ({}), useCreateSafetyReport: () => ({}) }));
vi.mock('@/contexts/ExtractionContext', () => ({ useAsyncExtraction: () => ({}) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: m.setStringAsync }));
vi.mock('@/lib/toast', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/openRecipeSource', () => ({ openRecipeSource: vi.fn() }));
vi.mock('@/utils/haptics', () => ({ haptics: { selection: vi.fn(), success: vi.fn() } }));
vi.mock('@/hooks/useRecipes', () => ({
  useRecipe: () => ({ data: m.unavailable ? undefined : { id: 'recipe-id', source_type: 'manual', source_url: 'manual:recipe',
    is_owner: m.isOwner, is_public: m.isPublic, moderation_status: m.moderationStatus, review_state: 'ready', content_revision: m.revision,
    extracted: { title: 'Rice', servings: m.servings, totalEstimatedCost: m.totalEstimatedCost, nutrition: m.nutrition, tags: m.tags, times: m.times, sharedCopy: m.sharedCopy,
      components: m.components ?? [{ name: 'Main', ingredients: [{ name: 'rice', quantity: '1', unit: 'cup' }], steps: ['Cook'] }] } } }),
  useToggleRecipeSharing: () => ({ mutateAsync: m.toggle }), useIsRecipeSaved: () => ({ data: m.savedLoading ? undefined : { is_saved: m.saved }, isLoading: m.savedLoading }), useSaveRecipe: () => ({ mutate: m.save, isPending: m.saveBusy }),
  useUnsaveRecipe: () => ({ mutate: m.unsave, isPending: false }), useRecipeNote: () => ({}), useUpdateRecipeNote: () => ({}), useDeleteRecipeNote: () => ({ mutateAsync: m.deleteNote }), useSimilarRecipes: () => ({ data: [] }),
}));
import { Alert } from 'react-native';
import { CaptureAccountChangedError } from '../lib/captureAccount';
import { showToast } from '@/lib/toast';
import { guestRecipeIntent } from '../lib/guestRecipeIntent';
import RecipeDetailScreen from '../app/recipe/[id]';

it.each([[null, 1, undefined], [4, 8, '8'], [1, 1, '1']] as const)(
  'plans from the actual detail organizer without inventing servings (source=%s, scaled=%s)',
  async (servings, scaled, expected) => {
    m.servings = servings; m.scaled = scaled; m.push.mockClear();
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(React.createElement(RecipeDetailScreen)));
      const organizer = renderer.container.queryAll(node => node.type === 'RecipeOrganizer')[0];
      await act(async () => organizer.props.onPlanRecipe());
      const route = m.push.mock.calls.at(-1)![0];
      expect(route.params.recipeId).toBe('recipe-id');
      expect(route.params.servings).toBe(expected);
      if (expected === undefined) expect(route.params).not.toHaveProperty('servings');
    } finally { await act(async () => renderer.unmount()); }
  },
);

it('deletes a note from the recipe, and keeps the note sheet’s promise when it can’t', async () => {
  const alert = vi.mocked(Alert.alert).mockClear(); m.deleteNote.mockReset().mockResolvedValue({}); vi.mocked(showToast).mockClear();
  const renderer = createRoot();
  try {
    await act(async () => renderer.render(<RecipeDetailScreen />));
    const notes = () => renderer.container.queryAll(node => node.type === 'RecipeOrganizer' && node.props.panels?.includes('notes'))[0].props;
    await act(async () => notes().onDeleteNote());
    expect(m.deleteNote).toHaveBeenCalledWith('recipe-id');
    expect(showToast).toHaveBeenCalledWith({ message: 'Note deleted', tone: 'success' });
    m.deleteNote.mockRejectedValueOnce(new Error('offline'));
    await act(async () => expect(notes().onDeleteNote()).rejects.toThrow('offline'));
    expect(alert).toHaveBeenCalledWith('Couldn’t delete note', expect.stringContaining('still here'));
    alert.mockClear();
    // Someone else is signed in by now: it isn't their note to hear about.
    m.deleteNote.mockRejectedValueOnce(new CaptureAccountChangedError());
    await act(async () => notes().onDeleteNote());
    expect(alert).not.toHaveBeenCalled();
  } finally { await act(async () => renderer.unmount()); }
});

it('retires the mounted detail contents when the same subject changes stable owner', async () => {
  await offlineRecipes.bindSubject('detail-subject'); await offlineRecipes.verify('detail-subject', 'owner-a');
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(root.container.queryAll(node => node.props.children === 'Rice').length).toBeGreaterThan(0);
    m.unavailable = true;
    await act(async () => { await offlineRecipes.verify('detail-subject', 'owner-b'); });
    expect(root.container.queryAll(node => node.props.children === 'Rice')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); m.unavailable = false; await offlineRecipes.clear(); }
});


it('checks ingredients independently and keeps the main Plan action scaled', async () => {
  m.servings = 4; m.scaled = 8; m.push.mockClear();
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const checkbox = () => root.container.queryAll(node => node.type === 'TouchableOpacity' && node.props.accessibilityRole === 'checkbox')[0];
    expect(checkbox().props.accessibilityState.checked).toBe(false);
    await act(async () => checkbox().props.onPress());
    expect(checkbox().props.accessibilityState.checked).toBe(true);
    m.revision += 1;
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(checkbox().props.accessibilityState.checked).toBe(false);
    await act(async () => checkbox().props.onPress());
    await act(async () => checkbox().props.onPress());
    expect(checkbox().props.accessibilityState.checked).toBe(false);
    const plan = root.container.queryAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Plan')[0];
    await act(async () => plan.props.onPress());
    expect(m.push.mock.calls.at(-1)?.[0].params.servings).toBe('8');
  } finally { await act(async () => root.unmount()); }
});


it('unmounts collapsed nutrition while retaining the chosen basis across reopening', async () => {
  m.nutrition = { perServing: { calories: 200, protein: 4, carbs: 44, fat: 1 } };
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const panels = () => root.container.queryAll(node => node.type === 'NutritionPanel');
    const toggle = () => root.container.queryAll(node => node.type === 'Pressable' &&
      String(node.props.accessibilityLabel).startsWith('Nutrition,'))[0];
    expect(panels()).toHaveLength(0);
    await act(async () => toggle().props.onPress());
    expect(panels()).toHaveLength(1);
    const order = root.container.queryAll(node => node.type === 'NutritionPanel' ||
      (node.type === 'Pressable' && String(node.props.accessibilityLabel).startsWith('Nutrition,')) ||
      (node.type === 'TouchableOpacity' && node.props.accessibilityLabel === 'Estimated cost'));
    expect(order.map(node => node.type === 'NutritionPanel' ? 'panel' : String(node.props.accessibilityLabel).startsWith('Nutrition,') ? 'Nutrition' : node.props.accessibilityLabel)).toEqual(['Nutrition', 'panel', 'Estimated cost']);
    await act(async () => panels()[0].props.onBasisChange('whole_recipe'));
    await act(async () => toggle().props.onPress());
    expect(panels()).toHaveLength(0);
    await act(async () => toggle().props.onPress());
    expect(panels()[0].props.selectedBasisId).toBe('whole_recipe');
  } finally { m.nutrition = undefined; await act(async () => root.unmount()); }
});


it.each([
  [true, null, 'On'],
  [false, null, 'Off'],
  [true, 'hidden', 'Under review'],
] as const)('shows honest Discover visibility (public=%s, moderation=%s)', async (isPublic, status, value) => {
  m.isPublic = isPublic; m.moderationStatus = status;
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    // Assert the rendered Text, rather than only the VoiceOver label.
    expect(root.container.queryAll(node => node.type === 'Text' && node.props.children === value)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    m.isPublic = false; m.moderationStatus = null;
  }
});

function effectiveStyle(style: any): Record<string, any> {
  return Array.isArray(style) ? Object.assign({}, ...style.map(effectiveStyle)) : style || {};
}

it.each(['light', 'dark'] as const)('keeps neutral steps and readable cost foregrounds in %s mode', async theme => {
  m.theme = theme; m.servings = 4; m.scaled = 8;
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const stepNumber = root.container.queryAll(node => node.type === 'Text' && node.props.children === 1);
    expect(stepNumber).toHaveLength(1);
    expect(effectiveStyle(stepNumber[0].props.style).color).toBe(Colors[theme].textSecondary);
    // Start cooking lives in the pinned bar only.
    expect(root.container.queryAll(node => node.type === 'Button' && node.props.title === 'Start cooking')).toHaveLength(0);
    expect(root.container.queryAll(node => node.type === 'RecipeCookBar')[0].props.primary.title).toBe('Start cooking');
    const cost = root.container.queryAll(node => node.type === 'TouchableOpacity' && node.props.accessibilityLabel === 'Estimated cost')[0];
    const amount = `$${(m.totalEstimatedCost! * 2).toFixed(2)}`;
    expect(cost.props.accessibilityValue).toEqual({ text: amount });
    expect(root.container.queryAll(node => node.type === 'Text' && node.props.children === amount)).toHaveLength(1);
    await act(async () => cost.props.onPress());
    const totalBox = root.container.queryAll(node => node.type === 'View' &&
      Array.isArray(node.props.children) && node.props.children.some((child: any) => child?.props?.children === 'Estimated Total Cost'));
    expect(totalBox).toHaveLength(1);
    const costLabels = totalBox[0].props.children.filter(Boolean);
    expect(costLabels).toHaveLength(3);
    for (const label of costLabels) expect(effectiveStyle(label.props.style).color).toBe(Colors[theme].onTint);
  } finally {
    await act(async () => root.unmount());
    m.theme = 'dark'; m.activeTab = 'ingredients'; m.servings = null; m.scaled = 1;
  }
});

it('shows only known facts, readable tags, and Scale only when servings are known', async () => {
  const texts = (root: ReturnType<typeof createRoot>) => root.container.queryAll(node => node.type === 'Text')
    .map(node => [node.props.children].flat().join(''));
  const scale = (root: ReturnType<typeof createRoot>) => root.container.queryAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Scale');
  m.servings = null; m.scaled = 1; m.times = {}; m.tags = ['peanut-butter-cookies', 'easy'];
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(texts(root).some(text => text.includes('—'))).toBe(false);
    const tags = () => root.container.queryAll(node => node.type === 'TouchableOpacity' && !!node.props.accessibilityLabel?.startsWith?.('More with the tag'));
    expect(tags().map(node => node.props.accessibilityLabel)).toEqual(['More with the tag Peanut butter cookies', 'More with the tag Easy']);
    tags()[0].props.onPress();
    expect(m.dismissTo).toHaveBeenLastCalledWith({ pathname: '/(tabs)/recipes', params: { tag: 'peanut-butter-cookies' } });
    m.isOwner = false;
    await act(async () => root.render(<RecipeDetailScreen />));
    tags()[1].props.onPress();
    expect(m.dismissTo).toHaveBeenLastCalledWith({ pathname: '/(tabs)/discover', params: { tag: 'easy' } });
    m.isOwner = true;
    expect(scale(root)).toHaveLength(0);
    m.servings = 4; m.scaled = 4; m.times = { total: '25 min' };
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(root.container.queryAll(node => node.props.accessibilityLabel === '25 min total')).toHaveLength(1);
    expect(root.container.queryAll(node => node.props.accessibilityLabel === '4 servings')).toHaveLength(1);
    expect(scale(root)).toHaveLength(1);
  } finally { await act(async () => root.unmount()); m.tags = []; m.times = {}; }
});

it('opens recipe-scoped chat from Ask in the pinned bar', async () => {
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const bar = root.container.queryAll(node => node.type === 'RecipeCookBar')[0];
    expect(root.container.queryAll(node => node.type === 'AskHafaPill')).toHaveLength(0);
    expect(root.container.queryAll(node => node.type === 'RecipeChatModal')[0].props.isVisible).toBe(false);
    await act(async () => bar.props.onAsk());
    const chat = root.container.queryAll(node => node.type === 'RecipeChatModal')[0];
    expect(chat.props.isVisible).toBe(true);
    expect(chat.props.recipe.id).toBe('recipe-id');
  } finally { await act(async () => root.unmount()); }
});

it('keeps one Ask entry for guests and preserves the recipe chat intent through sign-in', async () => {
  m.userId = null; m.push.mockClear();
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(root.container.queryAll(node => node.type === 'AskHafaPill')).toHaveLength(0);
    const bars = root.container.queryAll(node => node.type === 'RecipeCookBar');
    expect(bars).toHaveLength(1);
    await act(async () => bars[0].props.onAsk());
    expect(m.push).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(root.container.queryAll(node => node.type === 'RecipeChatModal')[0].props.isVisible).toBe(false);
    expect(guestRecipeIntent.bind(null)).toMatchObject({ recipeId: 'recipe-id', action: 'chat' });
  } finally { await act(async () => root.unmount()); m.userId = 'owner'; guestRecipeIntent.clear(); }
});

it('keeps a copy saved from someone’s link private, with the reason instead of the Public toggle', async () => {
  const texts = (root: ReturnType<typeof createRoot>) => root.container.queryAll(node => node.type === 'Text')
    .map(node => [node.props.children].flat().join(''));
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(texts(root)).toContain('Public in Discover');
    m.sharedCopy = { sharedBy: 'Lani' };
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(texts(root)).not.toContain('Public in Discover');
    expect(texts(root)).toContain('Saved from someone’s link. Only they can publish it.');
    const row = root.container.queryAll(node => node.props.accessibilityLabel === 'Private recipe, Saved from someone’s link. Only they can publish it.');
    expect(row).toHaveLength(1);
    expect(row[0].props.onPress).toBeUndefined();
  } finally { await act(async () => root.unmount()); m.sharedCopy = null; }
});

it('copies ingredients and steps from recipe detail and keeps detail text selectable', async () => {
  m.servings = null; m.scaled = 1; m.setStringAsync.mockClear();
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const copyIngredients = root.container.queryAll(node => node.props.accessibilityLabel === 'Copy ingredients');
    const copySteps = root.container.queryAll(node => node.props.accessibilityLabel === 'Copy steps');
    expect(copyIngredients).toHaveLength(1);
    expect(copySteps).toHaveLength(1);

    await act(async () => { copyIngredients[0].props.onPress(); await Promise.resolve(); });
    expect(m.setStringAsync).toHaveBeenCalledWith('1 cup rice');

    await act(async () => { copySteps[0].props.onPress(); await Promise.resolve(); });
    expect(m.setStringAsync).toHaveBeenCalledWith('1. Cook');

    const selectableTexts = root.container.queryAll(node => node.type === 'Text' && node.props.selectable === true)
      .map(node => [node.props.children].flat().join(''));
    expect(selectableTexts).toContain('Rice');
    expect(selectableTexts).toContain('Cook');
  } finally { await act(async () => root.unmount()); }
});

it('keeps the servings controls the same shape before and after the first change (UI-07)', async () => {
  const controls = (root: ReturnType<typeof createRoot>) => root.container.queryAll(node => node.type === 'TouchableOpacity' &&
    ['Decrease servings', 'Increase servings', 'Half, 2 servings', 'Original, 4 servings', 'Double, 8 servings'].includes(node.props.accessibilityLabel));
  m.servings = 4; m.scaled = 4;
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    const scale = root.container.queryAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Scale')[0];
    await act(async () => scale.props.onPress());
    expect(controls(root).map(node => node.props.accessibilityLabel)).toEqual([
      'Decrease servings', 'Increase servings', 'Half, 2 servings', 'Original, 4 servings', 'Double, 8 servings',
    ]);
    expect(controls(root)[3].props.accessibilityState.checked).toBe(true);
    m.scaled = 5;
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(controls(root).map(node => node.props.accessibilityLabel)).toEqual([
      'Decrease servings', 'Increase servings', 'Half, 2 servings', 'Original, 4 servings', 'Double, 8 servings',
    ]);
    expect(controls(root)[3].props.accessibilityState.checked).toBe(false);
  } finally { await act(async () => root.unmount()); m.servings = null; m.scaled = 1; }
});

it('pins Start cooking, and Save beside it only on someone else’s recipe', async () => {
  m.push.mockClear(); m.save.mockClear(); m.unsave.mockClear();
  const root = createRoot();
  const bar = () => root.container.queryAll(node => node.type === 'RecipeCookBar')[0].props;
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(bar().save).toBeUndefined();
    await act(async () => bar().primary.onPress());
    expect(m.push).toHaveBeenCalledTimes(1);

    m.isOwner = false;
    // Until it's known whether the recipe is saved, a tap can't do the wrong one.
    m.savedLoading = true;
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(bar().save.busy).toBe(true);
    m.savedLoading = false;
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(bar().save).toMatchObject({ saved: false, busy: false });
    await act(async () => bar().save.onPress());
    expect(m.save).toHaveBeenCalledWith('recipe-id');
    m.saved = true;
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(bar().save.saved).toBe(true);
    await act(async () => bar().save.onPress());
    expect(m.unsave).toHaveBeenCalledWith('recipe-id');
  } finally { await act(async () => root.unmount()); m.isOwner = true; m.saved = false; }
});

it('asks a guest to sign in before saving, and saves afterwards', async () => {
  m.userId = null; m.isOwner = false; m.push.mockClear(); m.save.mockClear();
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    await act(async () => root.container.queryAll(node => node.type === 'RecipeCookBar')[0].props.save.onPress());
    expect(m.push).toHaveBeenCalledWith('/(auth)/sign-in');
    expect(m.save).not.toHaveBeenCalled();
    expect(guestRecipeIntent.bind(null)).toMatchObject({ recipeId: 'recipe-id', action: 'save' });
  } finally { await act(async () => root.unmount()); m.userId = 'owner'; m.isOwner = true; guestRecipeIntent.clear(); }
});

it('runs one visibility change however fast the row is tapped, and allows the next one after', async () => {
  let finish: (result: unknown) => void = () => undefined;
  m.isPublic = true;
  m.toggle.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const root = createRoot();
  const row = () => root.container.queryAll(node => node.type === 'TouchableOpacity' && String(node.props.accessibilityLabel).startsWith('Public in Discover'))[0];
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    await act(async () => { void row().props.onPress(); void row().props.onPress(); });
    expect(m.toggle).toHaveBeenCalledTimes(1);
    await act(async () => finish({ is_public: false }));
    await act(async () => { void row().props.onPress(); });
    expect(m.toggle).toHaveBeenCalledTimes(2);
  } finally { m.isPublic = false; m.toggle.mockReset(); await act(async () => root.unmount()); }
});

it('shows an old saved recipe whose steps are missing or broken', async () => {
  m.components = [{ name: 'Main', ingredients: [{ name: 'rice' }, { name: null }], steps: ['Cook', null] }, { name: 'Sauce', ingredients: [] }];
  const root = createRoot();
  try {
    await act(async () => root.render(<RecipeDetailScreen />));
    expect(root.container.queryAll(node => node.type === 'RecipeDetailScroll')).toHaveLength(1);
  } finally { m.components = null; await act(async () => root.unmount()); }
});
