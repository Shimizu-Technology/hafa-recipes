import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recipe } from '@/types/recipe';

/** Both editors with the real draft hook over a pretend phone's storage: what's typed is kept, offered again, and gone once saved. */
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const phone = vi.hoisted(() => ({ storage: new Map<string, string>(), appState: null as null | ((state: string) => void),
  /** A slow phone: what storage waits for before it answers. */
  writing: null as Promise<void> | null, reading: null as Promise<void> | null }));
const mocks = vi.hoisted(() => ({
  recipe: null as Recipe | null, ownerId: 'stable-a' as string | null, params: {} as Record<string, string>, alert: vi.fn(), back: vi.fn(), replace: vi.fn(), dispatch: vi.fn(),
  editRecipe: vi.fn(async (_id: string, _data: any, _photo: string | null) => ({ id: 'r1' })), createManualRecipe: vi.fn(async (_data: any, _photo: string | null) => ({ id: 'new' })),
  guards: new Map<object, any>(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => { const value = phone.storage.get(key) ?? null; if (key.includes(':edit:')) await phone.reading; return value; }, setItem: async (key: string, value: string) => { await phone.writing; phone.storage.set(key, value); },
  removeItem: async (key: string) => { phone.storage.delete(key); }, getAllKeys: async () => [...phone.storage.keys()],
  multiRemove: async (keys: string[]) => { keys.forEach(key => phone.storage.delete(key)); }, multiGet: async (keys: string[]) => keys.map(key => [key, phone.storage.get(key) ?? null]),
} }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'file:///private' }, Directory: class { uri = 'file:///private/'; exists = false; }, File: class { exists = false; } }));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) => ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    Alert: { alert: mocks.alert }, AccessibilityInfo: { announceForAccessibility: vi.fn() }, ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
    AppState: { addEventListener: (_: string, listener: any) => { phone.appState = listener; return { remove: () => { phone.appState = null; } }; } },
    KeyboardAvoidingView: host('KeyboardAvoidingView'), Modal: host('Modal'), Platform: { OS: 'ios' }, ScrollView: host('ScrollView'), StyleSheet: { create: <T,>(styles: T) => styles },
    TouchableOpacity: host('TouchableOpacity'), View: host('View'), ActivityIndicator: host('ActivityIndicator'), Image: host('Image'),
    Keyboard: { dismiss: vi.fn(), addListener: () => ({ remove: vi.fn() }) }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock('expo-router/react-navigation', async () => {
  const { useRef } = await import('react');
  return { useIsFocused: () => true, usePreventRemove: (prevent: boolean, ask: any) => { const own = useRef({}).current; if (prevent) mocks.guards.set(own, ask); else mocks.guards.delete(own); } };
});
vi.mock('expo-router', async () => {
  const ReactModule = await import('react');
  return {
    useNavigation: () => ({ dispatch: mocks.dispatch }), useRouter: () => ({ back: mocks.back, replace: mocks.replace }), useLocalSearchParams: () => mocks.params,
    Stack: { Screen: ({ options }: any) => ReactModule.createElement('StackScreen', {}, options.headerRight?.()) },
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('expo-image-picker', () => ({ MediaTypeOptions: {} }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: 'clerk-a', isLoaded: true, isSignedIn: true }) }));
vi.mock('@/hooks/useRecipeQuery', () => ({
  useRecipeQuery: ({ queryKey }: { queryKey: string[] }) => queryKey[0] === 'recipe' ? { data: mocks.recipe, isLoading: false } : { data: { has_original: false } },
  useRecipeMutation: (options: any) => ({ isPending: false, mutate: (input: unknown) => { void Promise.resolve().then(() => options.mutationFn(input)).then(options.onSuccess, (error: Error) => options.onError(error, input)); } }),
  useRecipeQueryClient: () => ({ cancelQueries: async () => undefined, setQueriesData: vi.fn(), invalidateQueries: vi.fn() }),
}));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => JSON.stringify(['subject', mocks.ownerId, 'fixture', 0]) }));
vi.mock('@/hooks/useRecipes', () => ({ recipeKeys: { details: () => ['recipes', 'detail'] }, invalidateCreatedRecipeQueries: vi.fn() }));
vi.mock('@/hooks/useImportInbox', () => ({ useImportInbox: () => ({ ownerId: mocks.ownerId, entries: [] }) }));
vi.mock('@/hooks/useImportPreferences', () => ({ useImportPreferences: () => ({ ready: true, isPublic: false }) }));
vi.mock('@/hooks/useScaledServings', () => ({ useScaledServings: () => ({ isScaled: false, currentServings: 4 }) }));
vi.mock('@/hooks/usePublishingDisclosure', () => ({ usePublishingDisclosure: () => ({ requestPublishing: async () => true, didChoosePrivate: () => false, isCheckingDisclosure: false }) }));
vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/importInbox', () => ({ importInbox: { patch: vi.fn() } }));
vi.mock('@/lib/api', () => ({ api: { editRecipe: mocks.editRecipe, createManualRecipe: mocks.createManualRecipe } }));
vi.mock('@/components/UnitPicker', () => ({ UnitPicker: () => null }));
vi.mock('@/components/NutritionPanel', () => ({ NutritionPanel: (props: any) => React.createElement('NutritionPanel', props) }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) => ReactModule.createElement(name, props, props.children as React.ReactNode);
  return { TextInput: host('TextInput'), TextScaleContext: ReactModule.createContext(1), Text: host('Text'), View: host('View'),
    Button: ({ title, onPress }: any) => ReactModule.createElement('TouchableOpacity', { accessibilityLabel: title, onPress }), useColors: () => ({ tint: '#37745B', text: '#222', warning: '#a60' }) };
});
const rowDraws = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/quantityPresentation', async (original) => {
  const real = await original<typeof import('@/lib/quantityPresentation')>();
  return { ...real, spokenQuantity: (text: string) => { rowDraws.count += 1; return real.spokenQuantity(text); } };
});
import AddRecipeScreen from '../app/add-recipe';
import EditRecipeScreen from '../app/edit-recipe/[id]';

const EDIT = 'hafa_private_recipe_draft_v1:stable-a:edit:r1', WRITE = 'hafa_private_recipe_draft_v1:stable-a:manual';
const saved = { id: 'r1', content_revision: 5, is_public: false, review_state: 'ready', extracted: { title: 'Rice', servings: 4, times: {}, tags: [],
  components: [{ name: 'Main', steps: ['Combine.', 'Cook.'], ingredients: [{ name: 'Rice', quantity: '2', unit: 'cups' }, { name: 'Water', quantity: '3', unit: 'cups' }] }] } } as unknown as Recipe;

const settle = () => act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
async function openScreen(screen: React.ReactElement) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(screen); });
  await settle();
  return tree;
}
const find = (tree: ReactTestRenderer, type: string, label: string | RegExp) => tree.root.findAll(node => node.type === type as any
  && (typeof label === 'string' ? node.props.accessibilityLabel === label : label.test(node.props.accessibilityLabel ?? '')));
const press = async (tree: ReactTestRenderer, label: string | RegExp) => { await act(async () => { find(tree, 'TouchableOpacity', label)[0].props.onPress(); }); await settle(); };
const type = async (tree: ReactTestRenderer, label: string, text: string) => { await act(async () => find(tree, 'TextInput', label)[0].props.onChangeText(text)); };
const words = (tree: ReactTestRenderer) => tree.root.findAll(node => node.type === 'Text' as any).map(node => node.props.children).flat().join('\n');
/** The app leaves the screen: a call, the home button, or it's closed from the switcher. */
const leaveApp = async () => { await act(async () => phone.appState?.('inactive')); await settle(); };
/** Makes storage wait until the returned function is called. */
const slow = (what: 'writing' | 'reading') => { let go!: () => void; phone[what] = new Promise<void>(resolve => { go = resolve; }); return async () => { phone[what] = null; go(); await settle(); }; };
const answer = async (choice: string) => { await act(async () => mocks.alert.mock.calls.at(-1)![2].find((button: any) => button.text === choice).onPress()); await settle(); };

beforeEach(() => { vi.clearAllMocks(); phone.storage.clear(); mocks.guards.clear(); phone.appState = null; phone.writing = phone.reading = null; mocks.ownerId = 'stable-a'; mocks.recipe = structuredClone(saved); mocks.params = { id: 'r1' }; });

describe('Edit recipe', () => {
  it('keeps what was typed when the app is closed, offers it next time, and lets it go once it’s saved', async () => {
    let tree = await openScreen(<EditRecipeScreen />);
    expect(mocks.guards.size).toBe(0);
    await press(tree, /^Ingredient 2,/);
    await type(tree, 'Ingredient 2 amount', '4');
    await press(tree, 'Add ingredient');
    await type(tree, 'Ingredient 3 name', 'salt');
    await type(tree, 'Recipe notes', 'Rinse it well');
    await leaveApp();
    await act(async () => tree.unmount());

    tree = await openScreen(<EditRecipeScreen />);
    expect(words(tree)).toContain('You have changes you didn’t save');
    expect(words(tree)).not.toContain('The recipe was changed after them');
    // The saved recipe is on the page until the changes are asked for.
    expect(find(tree, 'TouchableOpacity', /^Ingredient 2, 3 cups Water/)).toHaveLength(1);
    await press(tree, 'Continue with them');
    expect(find(tree, 'TouchableOpacity', /^Ingredient 2, 4 cups Water/)).toHaveLength(1);
    expect(find(tree, 'TouchableOpacity', 'Ingredient 3, salt')).toHaveLength(1);
    expect(find(tree, 'TextInput', 'Recipe notes')[0].props.value).toBe('Rinse it well');

    await press(tree, 'Save');
    expect(mocks.editRecipe).toHaveBeenCalledOnce();
    expect(mocks.editRecipe.mock.calls[0][1]).toMatchObject({ notes: 'Rinse it well', components: [{ name: 'Main', ingredients: [{ name: 'Rice' }, { name: 'Water', quantity: '4' }, { name: 'salt' }], steps: ['Combine.', 'Cook.'] }] });
    expect(mocks.back).toHaveBeenCalledOnce();
    expect(phone.storage.has(EDIT)).toBe(false);
    await act(async () => tree.unmount());
  });

  it('takes the saved photo away only once it’s saved, and keeps that choice with the draft', async () => {
    mocks.recipe = { ...structuredClone(saved), thumbnail_url: 'https://images.example.test/rice.jpg' } as Recipe;
    const choices = () => mocks.alert.mock.calls.at(-1)![2].map((button: any) => button.text);
    let tree = await openScreen(<EditRecipeScreen />);
    await press(tree, 'Change recipe photo');
    expect(choices()).toEqual(['Take photo', 'Choose from library', 'Remove photo', 'Cancel']);
    await answer('Remove photo');
    expect(mocks.editRecipe).not.toHaveBeenCalled();
    await press(tree, 'Add recipe photo');
    expect(choices()).toEqual(['Take photo', 'Choose from library', 'Put back the saved photo', 'Cancel']);
    await answer('Put back the saved photo');
    expect(find(tree, 'TouchableOpacity', 'Change recipe photo')).toHaveLength(1);
    expect(mocks.guards.size).toBe(0);

    await press(tree, 'Change recipe photo'); await answer('Remove photo');
    await leaveApp(); await act(async () => tree.unmount());
    tree = await openScreen(<EditRecipeScreen />);
    await press(tree, 'Continue with them');
    expect(find(tree, 'TouchableOpacity', 'Add recipe photo')).toHaveLength(1);
    await press(tree, 'Save');
    expect(mocks.editRecipe).toHaveBeenCalledWith('r1', expect.objectContaining({ remove_photo: true, title: 'Rice' }), null, expect.any(Function));
    await act(async () => tree.unmount());
  });

  it('never asks to take a photo away that’s still there', async () => {
    mocks.recipe = { ...structuredClone(saved), thumbnail_url: 'https://images.example.test/rice.jpg' } as Recipe;
    const tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Red rice');
    await press(tree, 'Save');
    expect(mocks.editRecipe.mock.calls[0][1]).not.toHaveProperty('remove_photo');
    await act(async () => tree.unmount());
  });

  it('asks on the way out: kept for later, or thrown away', async () => {
    let tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Red rice');
    expect(mocks.guards.size).toBe(1);
    await act(async () => [...mocks.guards.values()][0]({ data: { action: 'back' } }));
    expect(mocks.alert).toHaveBeenLastCalledWith('Save your changes for later?', expect.any(String), expect.any(Array));
    await answer('Keep for later');
    expect(mocks.dispatch).toHaveBeenCalledWith('back');
    expect(JSON.parse(phone.storage.get(EDIT)!)).toMatchObject({ title: 'Red rice', revision: 5 });
    await act(async () => tree.unmount());

    tree = await openScreen(<EditRecipeScreen />);
    await press(tree, 'Continue with them');
    await act(async () => [...mocks.guards.values()][0]({ data: { action: 'back' } }));
    await answer('Delete changes');
    expect(phone.storage.has(EDIT)).toBe(false);
    await act(async () => tree.unmount());
  });

  it('has nothing to keep once a change is typed back out', async () => {
    const tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Ricee');
    await leaveApp();
    expect(phone.storage.has(EDIT)).toBe(true);
    await type(tree, 'Recipe title', 'Rice');
    await settle();
    expect([mocks.guards.size, phone.storage.has(EDIT)]).toEqual([0, false]);
    await act(async () => tree.unmount());
  });

  it('leaves no changes behind when Save, Delete changes or a change typed back out overtakes a draft still being written', async () => {
    for (const end of ['Save', 'Delete changes', 'typed back'] as const) {
      const tree = await openScreen(<EditRecipeScreen />);
      await type(tree, 'Recipe title', 'Red');
      await leaveApp();
      const written = slow('writing');
      await type(tree, 'Recipe title', 'Red rice');
      await leaveApp();
      if (end === 'Save') await press(tree, 'Save');
      else if (end === 'typed back') await type(tree, 'Recipe title', 'Rice');
      else { await act(async () => [...mocks.guards.values()][0]({ data: { action: 'back' } })); await answer('Delete changes'); }
      await settle();
      await written();
      expect([end, phone.storage.has(EDIT)]).toEqual([end, false]);
      await act(async () => tree.unmount());
      mocks.guards.clear();
    }
  });

  it('doesn’t offer the changes again once they’re on the page, however slow the phone is', async () => {
    let tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Red rice');
    await leaveApp(); await act(async () => tree.unmount());
    tree = await openScreen(<EditRecipeScreen />);
    const read = slow('reading');
    const { privateRecipeDrafts } = await import('@/lib/privateRecipeDrafts');
    // Another draft is saved, which reads this one again.
    await act(async () => { void privateRecipeDrafts.write(privateRecipeDrafts.lease('stable-a'), 'paste', { text: 'x' }); });
    await read();
    const again = slow('reading');
    await act(async () => { void privateRecipeDrafts.write(privateRecipeDrafts.lease('stable-a'), 'paste', { text: 'y' }); });
    await press(tree, 'Continue with them');
    await again();
    expect(words(tree)).not.toContain('You have changes you didn’t save');
    await type(tree, 'Recipe title', 'Red rice, loose');
    await leaveApp();
    expect(JSON.parse(phone.storage.get(EDIT)!).title).toBe('Red rice, loose');
    await act(async () => tree.unmount());
  });

  it('keeps a part’s card open while its name is empty', async () => {
    mocks.recipe!.extracted.components![0].name = 'Sauce';
    const tree = await openScreen(<EditRecipeScreen />);
    await press(tree, 'Part 1, Sauce');
    await type(tree, 'Name for recipe part 1', '');
    await type(tree, 'Name for recipe part 1', 'Marinade');
    await press(tree, 'Save');
    expect(mocks.editRecipe.mock.calls[0][1].components[0].name).toBe('Marinade');
    await act(async () => tree.unmount());
  });

  it('leaves an open, empty line alone when another is removed and put back', async () => {
    const tree = await openScreen(<EditRecipeScreen />);
    await press(tree, 'Add ingredient');
    await act(async () => find(tree, 'TouchableOpacity', /^Ingredient 1, /)[0].props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } }));
    await type(tree, 'Ingredient 2 name', 'salt');
    const { getToast, runToastAction } = await import('@/lib/toast');
    await act(async () => runToastAction(getToast()!.id));
    await press(tree, 'Save');
    expect(mocks.editRecipe.mock.calls[0][1].ingredients.map((item: any) => item.name)).toEqual(['Rice', 'Water', 'salt']);
    // The page has gone, and the Undo for it too.
    await act(async () => tree.unmount());
  });

  it('says when the recipe has changed since, and still gives the changes back', async () => {
    let tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Red rice');
    await leaveApp();
    await act(async () => tree.unmount());
    mocks.recipe = { ...structuredClone(saved), content_revision: 6 };
    tree = await openScreen(<EditRecipeScreen />);
    expect(words(tree)).toContain('The recipe was changed after them');
    await press(tree, 'Continue with them');
    expect(find(tree, 'TextInput', 'Recipe title')[0].props.value).toBe('Red rice');
    await act(async () => tree.unmount());
  });

  it('keeps the changes when the save fails', async () => {
    mocks.editRecipe.mockRejectedValueOnce(new Error('Offline'));
    const tree = await openScreen(<EditRecipeScreen />);
    await type(tree, 'Recipe title', 'Red rice');
    await leaveApp();
    await press(tree, 'Save');
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t save recipe', expect.any(String));
    expect([mocks.back.mock.calls.length, phone.storage.has(EDIT), mocks.guards.size]).toEqual([0, true, 1]);
    await act(async () => tree.unmount());
  });

  it('draws one line again for a letter, in a recipe of 30 ingredients and 20 steps', async () => {
    mocks.recipe!.extracted.components = [{ name: 'Main', ingredients: Array.from({ length: 30 }, (_, n) => ({ name: `thing ${n + 1}`, quantity: '1', unit: 'cup' })), steps: Array.from({ length: 20 }, (_, n) => `Step words ${n + 1}.`) }] as never;
    const tree = await openScreen(<EditRecipeScreen />);
    await press(tree, /^Ingredient 15,/);
    rowDraws.count = 0;
    await type(tree, 'Ingredient 15 name', 'thing 15 chopped');
    expect(rowDraws.count).toBe(0);
    // A move draws the lines that changed places, and no others.
    await press(tree, 'Done with ingredient 15');
    rowDraws.count = 0;
    await act(async () => find(tree, 'TouchableOpacity', /^Ingredient 20,/)[0].props.onAccessibilityAction({ nativeEvent: { actionName: 'moveUp' } }));
    expect(rowDraws.count).toBe(2);
    expect(find(tree, 'TouchableOpacity', /^Ingredient 19, 1 cup thing 20/)).toHaveLength(1);
    await act(async () => tree.unmount());
  });
});

describe('Write your own', () => {
  // As released 3.2.2 (commit aaeae655a) stored it: two flat lists, "1" or a time for ids, no parts, and its own way of naming what an estimate was for.
  const released = JSON.stringify({ title: 'Estufao', servings: '6', prepTime: '', cookTime: '1 hr', totalTime: '', notes: 'Mom’s', tags: 'dinner', isPublic: false, imageUri: null,
    ingredients: [{ id: '1', name: 'chicken thighs', quantity: '2', unit: 'lb', notes: 'bone in' }, { id: '1767000000001', name: 'garlic', quantity: '', unit: '', notes: '' }],
    steps: [{ id: '1', text: 'Brown the chicken.' }, { id: '1767000000002', text: 'Simmer until tender.' }],
    sourceNutrition: null, estimatedNutrition: { calories: 410 }, estimatedNutritionTotal: null, nutritionBasis: 'recipe_servings', nutritionAssumptions: [],
    nutritionFingerprint: JSON.stringify({ ingredients: [{ name: 'chicken thighs', quantity: '2', unit: 'lb', notes: 'bone in' }, { name: 'garlic', quantity: '', unit: '', notes: '' }], servings: '6' }) });

  const savePrivate = async (tree: ReactTestRenderer) => {
    const save = tree.root.findAll(node => node.type === 'TouchableOpacity' as any && node.findAll(child => child.type === 'Text' as any && child.props.children === 'Save private').length > 0).at(-1)!;
    await act(async () => save.props.onPress());
    await settle();
  };

  it('opens a draft from the version on phones today, and saves every word of it', async () => {
    phone.storage.set(WRITE, released);
    mocks.params = {};
    const tree = await openScreen(<AddRecipeScreen />);
    expect(words(tree)).toContain('Draft: Estufao');
    await press(tree, 'Resume draft');
    expect(find(tree, 'TouchableOpacity', /^Ingredient 1, 2 lb chicken thighs, bone in/)).toHaveLength(1);
    expect(find(tree, 'TouchableOpacity', 'Step 2, Simmer until tender.')).toHaveLength(1);
    // The estimate still counts: nothing it was worked out from has changed.
    expect(tree.root.findAll(node => node.type === 'NutritionPanel' as any)[0].props.nutrition.perServing).toMatchObject({ calories: 410 });
    await savePrivate(tree);
    expect(mocks.createManualRecipe.mock.calls[0][0]).toMatchObject({ title: 'Estufao', servings: 6, cook_time: '1 hr', notes: 'Mom’s', tags: ['dinner'], nutrition: { calories: 410 },
      ingredients: [{ name: 'chicken thighs', quantity: '2', unit: 'lb', notes: 'bone in' }, { name: 'garlic', quantity: null }], steps: ['Brown the chicken.', 'Simmer until tender.'] });
    expect(phone.storage.has(WRITE)).toBe(false);
    await act(async () => tree.unmount());
  });

  it('doesn’t give an older draft the equipment typed before it was opened', async () => {
    phone.storage.set(WRITE, released);
    mocks.params = {};
    const tree = await openScreen(<AddRecipeScreen />);
    await type(tree, 'Equipment, one item per line', 'Cast iron skillet');
    await press(tree, 'Resume draft'); await answer('Resume draft');
    await savePrivate(tree);
    expect(mocks.createManualRecipe.mock.calls[0][0]).toMatchObject({ title: 'Estufao', equipment: [] });
    await act(async () => tree.unmount());
  });

  it('keeps an estimated amount with the draft while the recipe it was for hasn’t changed', async () => {
    const estimate = { quantity: '2', unit: 'cups', reason: 'For 4 servings.' };
    const read = { initialData: JSON.stringify({ title: 'Rice', servings: 4, ingredients: [{ name: 'rice', quantity: null, unit: null, quantityEstimate: estimate }], steps: ['Cook.'] }), captureSource: 'text', isPublic: 'false' };
    for (const servings of [null, '8']) {
      mocks.createManualRecipe.mockClear(); phone.storage.clear();
      mocks.params = read;
      let tree = await openScreen(<AddRecipeScreen />);
      if (servings) await type(tree, 'Servings', servings);
      await leaveApp(); await act(async () => tree.unmount());
      mocks.params = {};
      tree = await openScreen(<AddRecipeScreen />);
      await press(tree, 'Resume draft');
      await savePrivate(tree);
      expect(mocks.createManualRecipe.mock.calls[0][0].ingredients[0].quantityEstimate).toEqual(servings ? null : estimate);
      await act(async () => tree.unmount());
    }
  });

  it('asks before leaving while the account’s drafts can’t be reached yet', async () => {
    mocks.params = {}; mocks.ownerId = null;
    const tree = await openScreen(<AddRecipeScreen />);
    expect(mocks.guards.size).toBe(0);
    await type(tree, 'Recipe title', 'Chicken kelaguen');
    expect(mocks.guards.size).toBe(1);
    await act(async () => tree.unmount());
  });

  it('keeps a renamed first part after the second is taken away', async () => {
    mocks.params = {};
    const tree = await openScreen(<AddRecipeScreen />);
    await press(tree, /^Add a part/);
    await press(tree, /^Done with part 2/);
    await press(tree, 'Part 1, Main');
    await type(tree, 'Name for recipe part 1', 'Kelaguen');
    await press(tree, /^Done with part 1/);
    await press(tree, /^Part 2,/);
    await press(tree, /^Remove part 2/);
    expect(find(tree, 'TouchableOpacity', 'Part 1, Kelaguen')).toHaveLength(1);
    expect(mocks.guards.size).toBe(1);
    await act(async () => tree.unmount());
  });
});
