vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
// This fixture tests immutable editor snapshots through its existing query/mutation stubs.
vi.mock('@/hooks/useRecipeQuery', async () => {
  const query = await import('@tanstack/react-query');
  return { useRecipeQuery: query.useQuery, useRecipeMutation: query.useMutation, useRecipeQueryClient: query.useQueryClient };
});
vi.mock('@/lib/importInbox', () => ({ importInbox: { patch: vi.fn(async () => undefined) } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'capture-id' }));
vi.mock('@/hooks/useRecipes', () => ({ recipeKeys: { details: () => ['recipes', 'detail'] }, invalidateCreatedRecipeQueries: (client: any, id: string) => { client.invalidateQueries({ queryKey: ['recipes'] }); client.invalidateQueries({ queryKey: ['discover'] }); } }));
vi.mock('@/hooks/useImportInbox', () => ({ useImportInbox: () => ({ ownerId: 'stable-a', entries: [{ id: 'capture-id', ownerId: 'stable-a' }] }) }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ preserveDraftImage: vi.fn(async (_owner: string, uri: string) => uri), privateRecipeDrafts: { assert: vi.fn(), lease: (owner: string) => ({ owner }), write: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) } }));
const kept = vi.hoisted(() => ({ kind: '', value: null as any, isOffered: false, finish: vi.fn(async () => undefined) }));
vi.mock('@/hooks/usePrivateRecipeDraft', () => ({ usePrivateRecipeDraft: (_owner: string, kind: string, value: unknown, hasContent: boolean) => {
  Object.assign(kept, { kind, value, isOffered: hasContent });
  return { available: null, ready: true, error: null, flush: vi.fn(), leave: vi.fn(async () => undefined), finish: kept.finish, resume: vi.fn(), discard: vi.fn() };
} }));
import React from 'react';
import * as disclosureHook from '@/hooks/usePublishingDisclosure';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recipe } from '@/types/recipe';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  requestPublishing: vi.fn(),
  captureSave: vi.fn(async (_input: unknown) => ({ id: 'saved-capture' })), replace: vi.fn(), editRecipe: vi.fn(), close: vi.fn(), alert: vi.fn(), choose: vi.fn(), setQueryData: vi.fn(), invalidateQueries: vi.fn(),
  mutationOptions: [] as Array<{ onSuccess?: (recipe: Recipe) => void }>,
  editorRecipe: null as Recipe | null, editorSubmit: vi.fn(), owner: 'owner-a', routeId: 'r1',
}));
const cacheMocks = vi.hoisted(() => ({
  setQueriesData: vi.fn(), cancelQueries: vi.fn(async () => undefined),
}));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) => ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    Alert: { alert: mocks.alert }, AccessibilityInfo: { announceForAccessibility: vi.fn() }, ActionSheetIOS: { showActionSheetWithOptions: mocks.choose }, KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'), Platform: { OS: 'ios' }, ScrollView: host('ScrollView'),
    StyleSheet: { create: <T,>(styles: T) => styles }, TextInput: host('TextInput'),
    TouchableOpacity: host('TouchableOpacity'), View: host('View'),
    ActivityIndicator: host('ActivityIndicator'), Image: host('Image'), Keyboard: { dismiss: vi.fn(), addListener: () => ({ remove: vi.fn() }) }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
const leaving = vi.hoisted(() => ({ prevent: false, ask: null as null | ((event: { data: { action: unknown } }) => void), dispatch: vi.fn() }));
vi.mock('expo-router/react-navigation', () => ({ usePreventRemove: (prevent: boolean, ask: typeof leaving.ask) => { leaving.prevent = prevent; leaving.ask = ask; } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: mocks.setQueryData, setQueriesData: cacheMocks.setQueriesData, cancelQueries: cacheMocks.cancelQueries, invalidateQueries: mocks.invalidateQueries }),
  useQuery: (options: { queryKey: string[] }) => options.queryKey[0] === 'recipe'
    ? { data: mocks.editorRecipe, isLoading: !mocks.editorRecipe }
    : { data: { has_original: false } },
  useMutation: (options: { onSuccess?: (recipe: Recipe) => void }) => { mocks.mutationOptions.push(options); return { mutate: mocks.editorSubmit, isPending: false }; },
}));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: mocks.owner, isLoaded: true }) }));
vi.mock('expo-router', async () => {
  const ReactModule = await import('react');
  return {
    useNavigation: () => ({ dispatch: leaving.dispatch }),
    useRouter: () => ({ back: mocks.close, replace: mocks.replace }), useLocalSearchParams: () => ({ id: mocks.routeId }),
    Stack: { Screen: ({ options }: any) => ReactModule.createElement('StackScreen', {}, options.headerRight?.()) },
  };
});
vi.mock('expo-image-picker', () => ({ MediaTypeOptions: {} }));
vi.mock('@/components/NutritionPanel', () => ({ NutritionPanel: () => null }));
vi.mock('@/hooks/usePublishingDisclosure', () => ({ usePublishingDisclosure: () => ({ requestPublishing: mocks.requestPublishing, didChoosePrivate: () => true, isCheckingDisclosure: false }) }));
vi.mock('@/lib/api', () => ({ api: { editRecipe: mocks.editRecipe, saveCapturedRecipe: mocks.captureSave } }));
vi.mock('@/components/UnitPicker', () => ({ UnitPicker: 'UnitPicker' }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  return { TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),
    Card: (props: Record<string, unknown>) => ReactModule.createElement('Card', props, props.children as React.ReactNode),
    Text: (props: Record<string, unknown>) => ReactModule.createElement('Text', props, props.children as React.ReactNode),
    Button: (props: Record<string, unknown>) => ReactModule.createElement('Button', props),
    View: (props: Record<string, unknown>) => ReactModule.createElement('View', props, props.children as React.ReactNode),
    useColors: () => ({ tint: '#37745B', text: '#222', textSecondary: '#555', background: '#fff', backgroundSecondary: '#eee', border: '#ccc' }),
  };
});
import * as publishing from '@/lib/recipePublishing';
import { RecipeDetailsReview } from '@/components/RecipeDetailsReview';
import EditRecipeScreen, { EditRecipeForm } from '../app/edit-recipe/[id]';

/** What the buttons that save say, in the top bar and at the end. */
const savingWords = (tree: ReactTestRenderer) => host(tree, 'Text').map(node => node.props.children).filter(text => ['Save', 'Save changes', 'Publish'].includes(text as string));

describe('recipe editor draft preservation', () => {
  it('saves an already-public recipe without asking to publish again', async () => {
    mocks.editorRecipe = { ...recipe, is_public: true };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      expect(savingWords(tree)).toEqual(['Save', 'Save changes']);
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ is_public: true }) }));
    } finally { await act(async () => tree.unmount()); }
  });
  it('keeps typed edits as this recipe’s own draft, and none when nothing changed', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    mocks.alert.mockClear(); leaving.dispatch.mockClear(); mocks.mutationOptions = [];
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      expect([kept.kind, kept.isOffered]).toEqual(['edit:r1', false]);
      // One box for the recipe, not one in every ingredient.
      expect(host(tree, 'TextInput', p => p.accessibilityLabel === 'Equipment, one item per line')).toHaveLength(1);
      // Opening and closing rows isn't a change, and neither is a line that was never typed on.
      await openRow(tree, 'Ingredient 1');
      await act(async () => host(tree, 'TouchableOpacity', p => p.accessibilityLabel === 'Add ingredient')[0].props.onPress());
      expect(kept.isOffered).toBe(false);
      await act(async () => host(tree, 'TextInput', p => p.accessibilityLabel === 'Equipment, one item per line')[0].props.onChangeText('- Large pot\n\nWooden spoon '));
      expect([kept.isOffered, kept.value.revision, kept.value.equipment]).toEqual([true, 5, '- Large pot\n\nWooden spoon ']);
      // Saving sends one piece a line, lets the draft go and leaves.
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.editorSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ equipment: ['Large pot', 'Wooden spoon'] }) }));
      await act(async () => { await (mocks.mutationOptions.at(-2) as any).onSuccess(recipe); });
      expect(kept.finish).toHaveBeenCalledOnce();
      expect(mocks.close).toHaveBeenCalledOnce();
    } finally { await act(async () => tree.unmount()); }
  });
  it('carries toggle confirmation through, under buttons that say Publish', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      expect(savingWords(tree)).toEqual(['Save', 'Save changes']);
      await act(async () => host(tree, 'TouchableOpacity', p => p.accessibilityLabel === 'Public in Discover')[0].props.onPress());
      expect(savingWords(tree)).toEqual(['Publish', 'Publish']);
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.requestPublishing).toHaveBeenCalledTimes(1);
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ is_public: true }) }));
    } finally { await act(async () => tree.unmount()); }
  });
  it('asks once before publishing, and not again at Save while others would see the same things', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const title = () => host(tree, 'TextInput', p => p.placeholder === 'Recipe name')[0];
      await act(async () => host(tree, 'TouchableOpacity', p => p.accessibilityLabel === 'Public in Discover')[0].props.onPress());
      expect(mocks.requestPublishing).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('They’ll see the title'));
      await act(async () => title().props.onChangeText('B'));
      await act(async () => { void host(tree, 'TouchableOpacity')[0].props.onPress(); });
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: 'B', is_public: true }) }));
    } finally { await act(async () => tree.unmount()); }
  });
  it('keeps unsaved scalar, ingredient, and step edits when a foreground refetch replaces the recipe object', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const input = (placeholder: string) => host(tree, 'TextInput', props => props.placeholder === placeholder)[0];
      await act(async () => {
        input('Recipe name').props.onChangeText('My rice');
        input('Tips, swaps or variations').props.onChangeText('My private draft');
      });
      await openRow(tree, 'Ingredient 1');
      await act(async () => input('Ingredient name').props.onChangeText('Brown rice'));
      await openRow(tree, 'Step 1');
      await act(async () => input('Describe this step').props.onChangeText('Simmer gently.'));
      mocks.editorRecipe = { ...structuredClone(recipe), thumbnail_url: 'https://example.test/new-cover.webp', is_public: false };
      await act(async () => tree.update(<EditRecipeScreen />));
      expect(input('Recipe name').props.value).toBe('My rice');
      expect(host(tree, 'TouchableOpacity', p => p.accessibilityLabel === 'Ingredient 1, 2 cups Brown rice')).toHaveLength(1);
      expect(input('Describe this step').props.value).toBe('Simmer gently.');
      expect(input('Tips, swaps or variations').props.value).toBe('My private draft');
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
        title: 'My rice', review_content_revision: 5,
      }) }));
    } finally { await act(async () => tree.unmount()); }
  });
  it('keeps a draft when a newer content revision arrives and reloads only after confirmation', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const title = () => host(tree, 'TextInput', props => props.placeholder === 'Recipe name')[0];
      await act(async () => title().props.onChangeText('Unsaved title'));
      mocks.editorRecipe = { ...structuredClone(recipe), is_public: false, content_revision: 6,
        extracted: { ...recipe.extracted, title: 'Updated rice' } };
      await act(async () => tree.update(<EditRecipeScreen />));
      expect(title().props.value).toBe('Unsaved title');
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.editorSubmit).not.toHaveBeenCalled();
      expect(mocks.alert).toHaveBeenCalledWith('Recipe changed', expect.any(String));
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Reload latest recipe')[0].props.onPress());
      expect(title().props.value).toBe('Unsaved title');
      const confirmation = mocks.alert.mock.calls.at(-1)![2];
      await act(async () => confirmation.find((option: any) => option.text === 'Reload').onPress());
      expect(title().props.value).toBe('Updated rice');
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.editorSubmit.mock.calls.at(-1)![0].data.review_content_revision).toBe(6);
    } finally { await act(async () => tree.unmount()); }
  });
  it.each(['save', 'restore'] as const)('refreshes connected caches after accepted %s completes on an unmounted editor, without stale UI', async operation => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    const options = mocks.mutationOptions.at(operation === 'save' ? -2 : -1)!;
    await act(async () => tree.unmount());
    mocks.invalidateQueries.mockClear(); mocks.alert.mockClear(); mocks.close.mockClear();
    await act(async () => options.onSuccess?.(recipe));
    for (const queryKey of [['recipes'], ['recipe', 'r1'], ['recipe-original', 'r1'], ['recipeVersions', 'list', 'r1'], ['recipeVersions', 'count', 'r1']]) {
      expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey });
    }
    expect(mocks.alert).not.toHaveBeenCalled(); expect(mocks.close).not.toHaveBeenCalled();
  });
  it.each([true, false])('reopens the saved visibility and revision before a refetch finishes (public=%s)', async isPublic => {
    const confirmation = vi.spyOn(disclosureHook, 'usePublishingDisclosure').mockReturnValue({
      requestPublishing: vi.fn(async () => true), isCheckingDisclosure: false,
    } as any);
    mocks.editorRecipe = { ...recipe, is_public: !isPublic };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    const save = mocks.mutationOptions.at(-2)!;
    await act(async () => tree.unmount());
    const saved = { ...recipe, content_revision: 6, is_public: isPublic, thumbnail_url: null };
    // Model the query cache while its invalidation/refetch is still pending.
    const page: any[] = [];
    cacheMocks.setQueriesData.mockImplementation((filter, data) => { if (filter.queryKey[0] === 'recipe') mocks.editorRecipe = data; else page.push([filter.queryKey, data({ ...recipe, thumbnail_url: 'https://old.example/photo.jpg', is_saved: true }), data(undefined)]); });
    try {
      await act(async () => { await save.onSuccess?.(saved); });
      expect(cacheMocks.cancelQueries).toHaveBeenCalledWith({ queryKey: ['recipe', 'r1'] });
      // The recipe's page behind it has the saved words and no photo at once, keeps what only it knows, and isn't made up if it was never opened.
      expect(page).toEqual([[['recipes', 'detail', 'r1'], expect.objectContaining({ content_revision: 6, thumbnail_url: null, is_saved: true }), undefined]]);
      await act(async () => { tree = create(<EditRecipeScreen />); });
      const visibility = host(tree, 'TouchableOpacity', props => props.accessibilityState?.checked)[0];
      expect(visibility.props.accessibilityLabel).toBe(isPublic ? 'Public in Discover' : 'Private');
      mocks.editorRecipe = structuredClone(saved); // Delayed GET now completes.
      await act(async () => tree.update(<EditRecipeScreen />));
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.alert).not.toHaveBeenCalledWith('Recipe changed', expect.any(String));
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
        is_public: isPublic, review_content_revision: 6,
      }) }));
    } finally {
      cacheMocks.setQueriesData.mockReset();
      confirmation.mockRestore();
      await act(async () => tree.unmount());
    }
  });
  it('shows a saved copy as private with the reason, and never offers to publish it', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false, extracted: { ...recipe.extracted, sharedCopy: { sharedBy: 'Lani' } } } as Recipe;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      expect(host(tree, 'TouchableOpacity', props => props.accessibilityLabel?.includes('Tap to'))).toHaveLength(0);
      expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Private recipe. Saved from someone’s link. Only they can publish it.').length).toBeGreaterThan(0);
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.editorSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ is_public: false }) }));
    } finally { await act(async () => tree.unmount()); }
  });
  it('starts a separate form when the recipe or account changes', async () => {
    mocks.editorRecipe = { ...recipe, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const title = () => host(tree, 'TextInput', props => props.placeholder === 'Recipe name')[0];
      await act(async () => title().props.onChangeText('Private first draft'));
      mocks.routeId = 'r2';
      mocks.editorRecipe = { ...recipe, id: 'r2', extracted: { ...recipe.extracted, title: 'Beans' } };
      await act(async () => tree.update(<EditRecipeScreen />));
      expect(title().props.value).toBe('Beans');
      await act(async () => title().props.onChangeText('Private second draft'));
      mocks.owner = 'owner-b';
      mocks.editorRecipe = { ...recipe, id: 'r2', extracted: { ...recipe.extracted, title: 'New account recipe' } };
      await act(async () => tree.update(<EditRecipeScreen />));
      expect(title().props.value).toBe('New account recipe');
    } finally { await act(async () => tree.unmount()); }
  });
});

const recipe = {
  id: 'r1', content_revision: 5, is_public: true, review_state: 'needs_review',
  extracted: { title: 'Rice', servings: 4, times: {}, tags: [], components: [{ name: 'Main', steps: ['Combine.', 'Cook.'], ingredients: [
    { name: 'Rice', quantity: '2', unit: 'cups' }, { name: 'Water', quantity: null, unit: 'cups' },
  ] }] },
  extraction_evidence: { version: 2, assessment: { issues: [{ code: 'missing_quantity', path: 'components.0.ingredients.1.quantity', message: 'Amount not stated.' }] } },
} as unknown as Recipe;

async function render(inputRecipe = recipe) {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<RecipeDetailsReview recipe={inputRecipe} onClose={mocks.close} onEdit={() => {}} />); });
  return tree;
}
/** One line opens at a time; the others are read from their labels. */
async function openRow(tree: ReactTestRenderer, name: string) {
  await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel?.startsWith(`${name},`))[0].props.onPress());
}
const rowLabel = (tree: ReactTestRenderer, name: string) => host(tree, 'TouchableOpacity', props => props.accessibilityLabel?.startsWith(`${name},`))[0]?.props.accessibilityLabel;
function host(tree: ReactTestRenderer, type: string, predicate: (props: any) => boolean = () => true) {
  return tree.root.findAll(node => node.type === type && predicate(node.props));
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.requestPublishing.mockResolvedValue(true); mocks.mutationOptions = []; mocks.editRecipe.mockResolvedValue({ ...recipe, review_state: 'ready' });
  mocks.editorRecipe = structuredClone(recipe); mocks.owner = 'owner-a'; mocks.routeId = 'r1';
});

describe('optional saved recipe review', () => {
  it('shows just the uncertain amount and allows leaving with no mutation', async () => {
    const tree = await render();
    expect(host(tree, 'TextInput')).toHaveLength(1);
    expect(host(tree, 'TextInput')[0].props.accessibilityLabel).toBe('Amount for Water');
    await act(async () => { host(tree, 'Button', props => props.title === 'Done')[0].props.onPress(); });
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.editRecipe).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
  it('saves a correction without checking title, instructions, or other ingredients', async () => {
    const tree = await render();
    await act(async () => { host(tree, 'TextInput')[0].props.onChangeText('3'); });
    await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
    expect(mocks.editRecipe).toHaveBeenCalledWith('r1', expect.objectContaining({
      review_content_revision: 5, verified_paths: ['components.0.ingredients.1.quantity'],
    }));
    const edit = mocks.editRecipe.mock.calls[0][1];
    expect(edit.components[0].ingredients[0]).toEqual(recipe.extracted.components[0].ingredients[0]);
    expect(edit).not.toHaveProperty('is_public');
    expect(mocks.close).toHaveBeenCalledOnce();
    await act(async () => tree.unmount());
  });
  it('keeps entered corrections after a failed save and permits retry', async () => {
    mocks.editRecipe.mockRejectedValueOnce(new Error('Offline'));
    const tree = await render();
    await act(async () => { host(tree, 'TextInput')[0].props.onChangeText('3'); });
    await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
    expect(mocks.alert).toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
    expect(host(tree, 'TextInput')[0].props.value).toBe('3');
    await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
    expect(mocks.close).toHaveBeenCalledOnce();
    await act(async () => tree.unmount());
  });
  it('resolves only an explicitly checked source warning without verifying all fields', async () => {
    const sourceRecipe = { ...recipe, extraction_evidence: { version: 2, assessment: { issues: [
      { code: 'source_warning', id: 'source-warning:abc', path: null, message: 'Oven temperature was unclear.' },
    ] } } };
    const tree = await render(sourceRecipe);
    expect(host(tree, 'TextInput')).toHaveLength(0);
    await act(async () => { host(tree, 'TouchableOpacity', props => props.accessibilityRole === 'checkbox')[0].props.onPress(); });
    await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
    expect(mocks.editRecipe).toHaveBeenCalledWith('r1', expect.objectContaining({
      review_content_revision: 5, verified_paths: [], resolved_issue_ids: ['source-warning:abc'],
    }));
    await act(async () => tree.unmount());
  });
  it('does not refill cleared account caches after the review is unmounted', async () => {
    let finish!: (value: Recipe) => void;
    mocks.editRecipe.mockReturnValueOnce(new Promise<Recipe>(resolve => { finish = resolve; }));
    const tree = await render();
    await act(async () => { host(tree, 'TextInput')[0].props.onChangeText('3'); });
    await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
    await act(async () => tree.unmount());
    await act(async () => finish(recipe));
    expect(mocks.setQueryData).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });
  it('prevents duplicate saves while a correction is in flight', async () => {
    let finish!: (value: Recipe) => void;
    mocks.editRecipe.mockReturnValueOnce(new Promise<Recipe>(resolve => { finish = resolve; }));
    const tree = await render();
    await act(async () => { host(tree, 'TextInput')[0].props.onChangeText('3'); });
    await act(async () => {
      const press = host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress;
      press(); press();
    });
    expect(mocks.editRecipe).toHaveBeenCalledOnce();
    await act(async () => finish(recipe));
    await act(async () => tree.unmount());
  });
});


it('shows the suggested amount and reason, and keeps estimate provenance when accepted', async () => {
  const estimated = structuredClone(recipe);
  const estimate = { quantity: '3', unit: 'cups', reason: 'For the stated rice amount.' };
  estimated.extracted.components[0].ingredients[1].quantityEstimate = estimate;
  estimated.extraction_evidence = { assessment: { issues: [{ code: 'estimated_quantity', path: 'components.0.ingredients.1.quantity', message: 'AI estimated this amount.' }] } };
  const tree = await render(estimated);
  expect(JSON.stringify(tree.toJSON())).toContain('3 cups · AI estimate');
  expect(JSON.stringify(tree.toJSON())).toContain(estimate.reason);
  expect(host(tree, 'TextInput')[0].props.value).toBe('');
  await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Keep AI estimate for Water')[0].props.onPress());
  await act(async () => host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress());
  const edit = mocks.editRecipe.mock.calls[0][1];
  expect(edit.components[0].ingredients[1]).toMatchObject({ quantity: null, quantityEstimate: estimate });
  await act(async () => tree.unmount());
});

it.each(['tbsp', ''])('requires explicit source unit %j before replacing an AI amount', async (unit) => {
  const estimated = structuredClone(recipe);
  const path = 'components.0.ingredients.1.quantity';
  estimated.extracted.components[0].ingredients[1] = {
    name: 'Salt', quantity: null, unit: null,
    quantityEstimate: { quantity: '1', unit: 'tsp', reason: 'For this batch.' },
  };
  const tree = await render(estimated);
  await act(async () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Amount for Salt')[0].props.onChangeText('1'));
  const unitInput = host(tree, 'TextInput', props => props.accessibilityLabel === 'Unit for Salt')[0];
  expect(unitInput.props.value).toBe('');
  expect(unitInput.props.placeholder).toBe('e.g. tsp');
  await act(async () => host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress());
  expect(mocks.editRecipe).not.toHaveBeenCalled();
  expect(mocks.alert).toHaveBeenCalledWith('Couldn’t save changes', 'Confirm the unit for Salt, or choose No unit.');
  if (unit) {
    await act(async () => unitInput.props.onChangeText(unit));
  } else {
    await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'No unit for Salt')[0].props.onPress());
  }
  await act(async () => host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress());
  const edit = mocks.editRecipe.mock.calls[0][1];
  expect(edit.components[0].ingredients[1]).toMatchObject({ quantity: '1', unit: unit || null, quantityEstimate: null });
  expect(edit.verified_paths).toEqual(unit ? [path, 'components.0.ingredients.1.unit'] : [path]);
  await act(async () => tree.unmount());
});

it('saves a rejected multi-component capture through the canonical editor with its original capture ID', async () => {
  const captured = structuredClone(recipe);
  captured.is_public = false;
  captured.extraction_evidence = undefined;
  captured.extracted.components = [1, 2, 3].map(i => ({ name: `Part ${i}`, notes: `Family note ${i}`, ingredients: [{ name: `Ingredient ${i}`, quantity: '1', unit: 'cup', notes: `Note ${i}` }], steps: [`Cook ${i}`] }));
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeForm owner="subject-a" capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }} />); });
  const save = tree.root.findAllByType('TouchableOpacity' as any).find(node => node.findAllByType('Text' as any).some(text => ['Save', 'Publish'].includes(text.props.children as string)));
  // Invoke the immutable snapshot through the existing mutation harness.
  await act(async () => save!.props.onPress());
  const snapshot = mocks.editorSubmit.mock.calls.at(-1)![0];
  const options = mocks.mutationOptions.find((option: any) => option.mutationFn) as any;
  await act(async () => options.mutationFn(snapshot));
  expect(mocks.captureSave.mock.calls.at(-1)![0]).toMatchObject({ capture_id: 'capture-id', extracted: { components: captured.extracted.components } });
  expect(mocks.editRecipe).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

it('keeps the exact Private capture request through a failed save and relaunched Retry', async () => {
  const { privateRecipeDrafts } = await import('@/lib/privateRecipeDrafts');
  const captured = structuredClone(recipe);
  captured.is_public = true; captured.extraction_evidence = undefined;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeForm owner="subject-a" capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }} />); });
  try {
    await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Private')[0].props.onPress());
    expect(mocks.alert).not.toHaveBeenCalled();
    const save = tree.root.findAllByType('TouchableOpacity' as any).find(node => node.findAllByType('Text' as any).some(text => ['Save', 'Publish'].includes(text.props.children as string)));
    await act(async () => save!.props.onPress());
    const snapshot = mocks.editorSubmit.mock.calls.at(-1)![0];
    expect(snapshot.data.is_public).toBe(false);
    const options = mocks.mutationOptions.at(-2) as any;
    await act(async () => options.mutationFn(snapshot));
    expect((mocks.captureSave.mock.calls.at(-1)![0] as any).is_public).toBe(false);
    await act(async () => options.onError(new Error('Network Error'), snapshot));
    const stored = vi.mocked(privateRecipeDrafts.write).mock.calls.at(-1)![2] as any;
    expect(stored.recipe.is_public).toBe(false);
    expect(stored.request).toMatchObject({ capture_id: 'capture-id', is_public: false, source_type: captured.source_type === 'text' ? 'text' : 'photo' });
    const { requestGuard, ...attempt } = mocks.captureSave.mock.calls.at(-1)![0] as any;
    expect(stored.request).toEqual(attempt);
    const { saveCaptureOrRecover } = await import('@/lib/captureSave');
    const saved = new Map();
    const retry = vi.fn(async (request: any) => { saved.set(request.capture_id, request); return { id: 'one-recipe' }; });
    await saveCaptureOrRecover(stored.request, 'Guam', retry);
    await saveCaptureOrRecover(stored.request, 'Guam', retry);
    expect([...saved.values()]).toHaveLength(1);
    expect([...saved.values()][0].is_public).toBe(false);
  } finally { await act(async () => tree.unmount()); }
});
it('invalidates library and picker queries and acknowledges the inbox after canonical capture confirmation', async () => {
  const { importInbox } = await import('@/lib/importInbox');
  mocks.mutationOptions.length = 0; mocks.invalidateQueries.mockClear();
  const captured = { ...structuredClone(recipe), is_public: false, extraction_evidence: undefined };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeForm owner="subject-a" capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }} />); });
  const options = mocks.mutationOptions.find((option: any) => option.mutationFn) as any;
  await act(async () => options.onSuccess({ id: 'saved-capture' }));
  expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['recipes'] });
  expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['discover'] });
  expect(importInbox.patch).toHaveBeenCalledWith('capture-id', expect.objectContaining({ state: 'accepted', recipeId: 'saved-capture' }));
  await act(async () => tree.unmount());
});

it('lets long part and ingredient notes wrap and preserves their text on save', async () => {
  mocks.editorRecipe = { ...recipe, is_public: false, extracted: { ...recipe.extracted, components: [{ ...recipe.extracted.components[0], name: 'Rice' }] } };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeScreen />); });
  try {
    const field = (label: string) => host(tree, 'TextInput', props => props.accessibilityLabel === label)[0];
    const notes = 'Keep refrigerated until serving. Pack the sauce separately so the vegetables stay crisp.';
    for (const [row, label] of [['Part 1', 'Notes for recipe part 1'], ['Ingredient 1', 'Ingredient 1 notes']]) {
      await openRow(tree, row);
      expect(field(label).props.multiline).toBe(true);
      await act(async () => field(label).props.onChangeText(notes));
      expect(field(label).props.value).toBe(notes);
    }
    await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
    const component = mocks.editorSubmit.mock.calls.at(-1)![0].data.components[0];
    expect(component.notes).toBe(notes);
    expect(component.ingredients[0].notes).toBe(notes);
  } finally { await act(async () => tree.unmount()); }
});

it.each([true, false])('confirms an unsaved public capture and saves the chosen visibility (%s)', async approved => {
  const captured = { ...structuredClone(recipe), is_public: true, extraction_evidence: undefined };
  mocks.requestPublishing.mockResolvedValueOnce(approved);
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeForm owner="subject-a" capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }} />); });
  try {
    const save = tree.root.findAllByType('TouchableOpacity' as any).find(node => node.findAllByType('Text' as any).some(text => ['Save', 'Publish'].includes(text.props.children as string)))!;
    await act(async () => { save.props.onPress(); save.props.onPress(); });
    expect(mocks.requestPublishing).toHaveBeenCalledTimes(1);
    // Nothing about a photo or a link: a capture's pages are never published.
    expect(mocks.requestPublishing).toHaveBeenCalledWith('They’ll see the title, ingredients, steps, recipe notes and your contributor name. Your personal notes stay private. You can make it private again later.');
    expect(mocks.editorSubmit).toHaveBeenCalledTimes(1);
    const snapshot = mocks.editorSubmit.mock.calls.at(-1)![0];
    expect(snapshot.data.is_public).toBe(approved);
    expect(snapshot.captureRequest.is_public).toBe(approved);
  } finally { await act(async () => tree.unmount()); }
});

it('does not reuse a stale Keep private choice when the edit has no publishing preview', async () => {
  const preview = vi.spyOn(publishing, 'formatPublishDisclosure').mockReturnValue('');
  const captured = { ...structuredClone(recipe), is_public: true, extraction_evidence: undefined };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<EditRecipeForm owner="subject-a" capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }} />); });
  try {
    const save = tree.root.findAllByType('TouchableOpacity' as any).find(node => node.findAllByType('Text' as any).some(text => ['Save', 'Publish'].includes(text.props.children as string)))!;
    await act(async () => save.props.onPress());
    expect(mocks.requestPublishing).not.toHaveBeenCalled();
    expect(mocks.editorSubmit).not.toHaveBeenCalled();
  } finally {
    preview.mockRestore();
    await act(async () => tree.unmount());
  }
});

describe('optional AI estimate suggestion beside blank amount', () => {
  const estimate = { quantity: '3', unit: 'cups', reason: 'For the stated rice amount.' };
  const makeEstimatedRecipe = () => {
    const value = structuredClone(recipe);
    value.extracted.components[0].ingredients[1] = {
      name: 'Water',
      quantity: null,
      unit: null,
      quantityEstimate: { ...estimate },
    };
    value.extraction_evidence = {
      version: 2,
      assessment: {
        issues: [
          {
            code: 'estimated_quantity',
            path: 'components.0.ingredients.1.quantity',
            message: 'AI estimated this amount from the recipe context.',
          },
        ],
      },
      fields: [
        { path: 'title', status: 'supported' },
        { path: 'components.0.ingredients.0.name', status: 'supported' },
        { path: 'components.0.ingredients.0.quantity', status: 'supported', quantityStatus: 'supported' },
        { path: 'components.0.ingredients.0.unit', status: 'supported' },
        { path: 'components.0.ingredients.1.name', status: 'supported' },
        { path: 'components.0.ingredients.1.quantity', status: 'estimated', quantityStatus: 'estimated' },
        { path: 'components.0.steps.0', status: 'supported' },
        { path: 'components.0.steps.1', status: 'supported' },
      ],
    };
    return value;
  };

  it('never auto-fills in review, clears typed input when picking the suggestion, and clears suggestion when typing', async () => {
    const tree = await render(makeEstimatedRecipe());
    try {
      const amountInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Amount for Water')[0];
      const keepSuggestion = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Keep AI estimate for Water')[0];
      const leaveBlank = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Confirm the source gives no amount for Water')[0];

      // Initially blank and clearly flagged beside the optional suggestion; Done saves nothing.
      expect(amountInput().props.value).toBe('');
      expect(JSON.stringify(tree.toJSON())).toContain('Amount wasn’t stated in the source.');
      expect(JSON.stringify(tree.toJSON())).toContain('Optional suggestion · 3 cups · AI estimate');
      expect(keepSuggestion().props.accessibilityState.checked).toBe(false);
      await act(async () => { host(tree, 'Button', props => props.title === 'Done')[0].props.onPress(); });
      expect(mocks.editRecipe).not.toHaveBeenCalled();

      // Picking the suggestion after typing clears typed input; typing again clears the suggestion.
      await act(async () => amountInput().props.onChangeText('4'));
      expect(amountInput().props.value).toBe('4');
      await act(async () => keepSuggestion().props.onPress());
      expect(amountInput().props.value).toBe('');
      expect(keepSuggestion().props.accessibilityState.checked).toBe(true);

      await act(async () => amountInput().props.onChangeText('4'));
      expect(keepSuggestion().props.accessibilityState.checked).toBe(false);

      // Choosing to leave blank removes the suggestion and verifies the field.
      await act(async () => leaveBlank().props.onPress());
      expect(amountInput().props.value).toBe('');
      expect(leaveBlank().props.accessibilityState.checked).toBe(true);
      await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
      const edit = mocks.editRecipe.mock.calls[0][1];
      expect(edit.components[0].ingredients[1]).toMatchObject({ quantity: null, quantityEstimate: null });
      expect(edit.verified_paths).toEqual(['components.0.ingredients.1.quantity']);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('keeps the amount blank in EditRecipeScreen until the cook picks the AI suggestion or types one', async () => {
    mocks.editorRecipe = { ...makeEstimatedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const amountInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 amount')[0];
      const unitInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 unit')[0];
      const useSuggestion = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Use AI estimate for Water');

      // Starts blank, never filled in, and the closed line says an amount is waiting.
      expect(rowLabel(tree, 'Ingredient 2')).toBe('Ingredient 2, Water, Suggested: 3 cups');
      await openRow(tree, 'Ingredient 2');
      expect(amountInput().props.value).toBe('');
      expect(unitInput().props.value).toBe('');
      expect(useSuggestion()).toHaveLength(1);

      // Choice 1: Cook picks the AI suggestion.
      await act(async () => useSuggestion()[0].props.onPress());
      expect(amountInput().props.value).toBe('3');
      expect(unitInput().props.value).toBe('cups');
      expect(useSuggestion()).toHaveLength(0);

      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const picked = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(picked.components[0].ingredients[1]).toMatchObject({
        name: 'Water',
        quantity: '3',
        unit: 'cups',
        quantityEstimate: null,
      });
      expect(picked.verified_paths).toContain('components.0.ingredients.1.quantity');
      expect(picked.verified_paths).toContain('components.0.ingredients.1.unit');
    } finally {
      await act(async () => tree.unmount());
    }

    // Choice 2: Cook ignores the suggestion and types their own amount.
    mocks.editorSubmit.mockClear();
    mocks.editorRecipe = { ...makeEstimatedRecipe(), is_public: false };
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const amountInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 amount')[0];
      const unitInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 unit')[0];

      await openRow(tree, 'Ingredient 2');
      expect(amountInput().props.value).toBe('');
      await act(async () => {
        amountInput().props.onChangeText('2.5');
        unitInput().props.onChangeText('cups');
      });
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const typed = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(typed.components[0].ingredients[1]).toMatchObject({
        name: 'Water',
        quantity: '2.5',
        unit: 'cups',
        quantityEstimate: null,
      });
      expect(typed.verified_paths).toContain('components.0.ingredients.1.quantity');
      expect(typed.verified_paths).toContain('components.0.ingredients.1.unit');
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('lets the cook confirm no amount on an estimated blank in EditRecipeScreen, matching review semantics', async () => {
    mocks.editorRecipe = { ...makeEstimatedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const amountInput = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 amount')[0];
      const useSuggestion = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Use AI estimate for Water');
      const confirmNoAmount = () => host(
        tree,
        'TouchableOpacity',
        props => props.accessibilityLabel === "Confirm this recipe doesn't give an amount for Water",
      );

      await openRow(tree, 'Ingredient 2');
      expect(amountInput().props.value).toBe('');
      expect(useSuggestion()).toHaveLength(1);
      expect(confirmNoAmount()).toHaveLength(1);

      await act(async () => confirmNoAmount()[0].props.onPress());
      expect(amountInput().props.value).toBe('');
      expect(useSuggestion()).toHaveLength(0);
      expect(confirmNoAmount()).toHaveLength(0);
      expect(JSON.stringify(tree.toJSON())).toContain('Confirmed: this recipe doesn’t give an amount.');

      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const confirmed = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(confirmed.components[0].ingredients[1]).toMatchObject({
        name: 'Water',
        quantity: null,
        unit: null,
        quantityEstimate: null,
      });
      expect(confirmed.verified_paths).toContain('components.0.ingredients.1.quantity');
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('hides the confirm-blank action in capture mode while keeping Use suggestion available', async () => {
    const captured = { ...makeEstimatedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(
        <EditRecipeForm
          owner="subject-a"
          capture={{ id: 'capture-id', ownerId: 'stable-a', recipe: captured, guard: vi.fn() }}
        />,
      );
    });
    try {
      const useSuggestion = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Use AI estimate for Water');
      const confirmNoAmount = () => host(
        tree,
        'TouchableOpacity',
        props => props.accessibilityLabel === "Confirm this recipe doesn't give an amount for Water",
      );

      await openRow(tree, 'Ingredient 2');
      expect(useSuggestion()).toHaveLength(1);
      expect(confirmNoAmount()).toHaveLength(0);
      expect(JSON.stringify(tree.toJSON())).not.toContain('This recipe doesn’t give an amount');
    } finally {
      await act(async () => tree.unmount());
    }
  });
});

describe('linked-site amount suggestion beside blank amount', () => {
  const site = 'cookingsite.example';
  const makeLinkedRecipe = () => {
    const value = structuredClone(recipe);
    value.extracted.components[0].ingredients = [
      // A stale suggestion on a stated amount is never shown.
      { name: 'Rice', quantity: '2', unit: 'cups', siteSuggestion: { quantity: '9', unit: 'cups', site } },
      { name: 'Water', quantity: null, unit: null, siteSuggestion: { quantity: '3', unit: 'cups', site } },
      { name: 'Salt', quantity: null, unit: null, siteSuggestion: { quantity: '1', unit: 'tsp', site } },
    ];
    value.extraction_evidence = { version: 2, assessment: { issues: [
      { code: 'missing_quantity', path: 'components.0.ingredients.1.quantity', message: 'Amount not stated.' },
      { code: 'missing_quantity', path: 'components.0.ingredients.2.quantity', message: 'Amount not stated.' },
    ] } };
    return value;
  };
  // Host nodes and their labels in order; values and checked states are excluded.
  const skeleton = (tree: ReactTestRenderer) => tree.root
    .findAll(node => typeof node.type === 'string')
    .map(node => `${node.type as string}:${node.props.accessibilityLabel ?? ''}`);
  const useWater = (tree: ReactTestRenderer) => host(tree, 'TouchableOpacity', props =>
    props.accessibilityRole === 'checkbox' && /^Use 3 cups from cookingsite\.example for Water$/.test(props.accessibilityLabel))[0];

  it('offers the site amount only beside blanks, labelled with the site, and never fills it in', async () => {
    const tree = await render(makeLinkedRecipe());
    try {
      const text = JSON.stringify(tree.toJSON());
      expect(text).toContain(`From ${site} · 3 cups`);
      expect(text).toContain(`From ${site} · 1 tsp`);
      expect(text).not.toContain('9 cups');
      const labels = host(tree, 'Text').map(node => node.props.accessibilityLabel).filter(Boolean);
      expect(labels).toContain(`Suggested amount from ${site}: 3 cups. The post didn’t say this amount.`);
      expect(host(tree, 'TextInput', props => props.accessibilityLabel === 'Amount for Water')[0].props.value).toBe('');
      expect(useWater(tree).props.accessibilityState.checked).toBe(false);
      await act(async () => { host(tree, 'Button', props => props.title === 'Done')[0].props.onPress(); });
      expect(mocks.editRecipe).not.toHaveBeenCalled();
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('accepting fills that one amount without moving anything, and saves only that amount', async () => {
    const tree = await render(makeLinkedRecipe());
    try {
      const before = skeleton(tree);
      await act(async () => useWater(tree).props.onPress());
      expect(skeleton(tree)).toEqual(before);
      expect(host(tree, 'TextInput', props => props.accessibilityLabel === 'Amount for Water')[0].props.value).toBe('3');
      expect(host(tree, 'TextInput', props => props.accessibilityLabel === 'Unit for Water')[0].props.value).toBe('cups');
      expect(host(tree, 'TextInput', props => props.accessibilityLabel === 'Amount for Salt')[0].props.value).toBe('');
      expect(useWater(tree).props.accessibilityState.checked).toBe(true);

      await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
      const edit = mocks.editRecipe.mock.calls[0][1];
      expect(edit.components[0].ingredients[1]).toMatchObject({ quantity: '3', unit: 'cups', siteSuggestion: null });
      expect(edit.components[0].ingredients[2]).toMatchObject({ quantity: null, siteSuggestion: { quantity: '1', unit: 'tsp', site } });
      expect(edit.verified_paths).toEqual(['components.0.ingredients.1.quantity', 'components.0.ingredients.1.unit']);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('accepts and un-accepts in the editor in place, keeping other suggestions unsaved', async () => {
    mocks.editorRecipe = { ...makeLinkedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const amount = (n: number) => host(tree, 'TextInput', props => props.accessibilityLabel === `Ingredient ${n} amount`)[0];
      const unit = (n: number) => host(tree, 'TextInput', props => props.accessibilityLabel === `Ingredient ${n} unit`)[0];
      expect(rowLabel(tree, 'Ingredient 2')).toBe('Ingredient 2, Water, Suggested: 3 cups');
      await openRow(tree, 'Ingredient 2');
      expect(JSON.stringify(tree.toJSON())).toContain(`From ${site} · 3 cups`);
      expect(JSON.stringify(tree.toJSON())).not.toContain('9 cups');
      expect(amount(2).props.value).toBe('');

      const before = skeleton(tree);
      await act(async () => useWater(tree).props.onPress());
      expect(skeleton(tree)).toEqual(before);
      expect([amount(2).props.value, unit(2).props.value]).toEqual(['3', 'cups']);
      expect(rowLabel(tree, 'Ingredient 3')).toBe('Ingredient 3, Salt, Suggested: 1 tsp');
      expect(useWater(tree).props.accessibilityState.checked).toBe(true);

      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const saved = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(saved.components[0].ingredients[1]).toMatchObject({ quantity: '3', unit: 'cups', siteSuggestion: null });
      expect(saved.components[0].ingredients[2]).toMatchObject({ quantity: null, siteSuggestion: { quantity: '1', unit: 'tsp', site } });

      await act(async () => useWater(tree).props.onPress());
      expect(skeleton(tree)).toEqual(before);
      expect(amount(2).props.value).toBe('');
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('undo in the editor restores the unit and review state, so a save keeps nothing from the suggestion', async () => {
    mocks.editorRecipe = { ...makeLinkedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      const amount = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 amount')[0];
      const unit = () => host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 unit')[0];
      await openRow(tree, 'Ingredient 2');
      await act(async () => useWater(tree).props.onPress());
      expect(unit().props.value).toBe('cups');
      await act(async () => useWater(tree).props.onPress());
      expect([amount().props.value, unit().props.value]).toEqual(['', '']);
      expect(useWater(tree).props.accessibilityState.checked).toBe(false);

      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const saved = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(saved.components[0].ingredients[1]).toMatchObject({ quantity: null, unit: null, siteSuggestion: { quantity: '3', unit: 'cups', site } });
      expect(saved.verified_paths).not.toContain('components.0.ingredients.1.quantity');
      expect(saved.verified_paths).not.toContain('components.0.ingredients.1.unit');
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('renaming an ingredient in the editor drops its site suggestion', async () => {
    mocks.editorRecipe = { ...makeLinkedRecipe(), is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    try {
      await openRow(tree, 'Ingredient 2');
      const name = host(tree, 'TextInput', props => props.accessibilityLabel === 'Ingredient 2 name')[0];
      await act(async () => name.props.onChangeText('Stock'));
      expect(JSON.stringify(tree.toJSON())).not.toContain(`From ${site} · 3 cups`);
      await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
      const saved = mocks.editorSubmit.mock.calls.at(-1)![0].data;
      expect(saved.components[0].ingredients[1]).toMatchObject({ name: 'Stock', quantity: null, siteSuggestion: null });
    } finally {
      await act(async () => tree.unmount());
    }
  });

  const openEditor = async (value: Recipe) => {
    mocks.editorRecipe = { ...value, is_public: false };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<EditRecipeScreen />); });
    return tree;
  };
  const field = (tree: ReactTestRenderer, label: string) => host(tree, 'TextInput', props => props.accessibilityLabel === label)[0];
  const saveEditor = async (tree: ReactTestRenderer) => {
    await act(async () => host(tree, 'TouchableOpacity')[0].props.onPress());
    return mocks.editorSubmit.mock.calls.at(-1)![0].data;
  };

  it('re-entering the same unit or amount keeps undo exact', async () => {
    const tree = await openEditor(makeLinkedRecipe());
    try {
      await openRow(tree, 'Ingredient 2');
      await act(async () => useWater(tree).props.onPress());
      await act(async () => field(tree, 'Ingredient 2 unit').props.onChangeText('cups'));
      await act(async () => field(tree, 'Ingredient 2 amount').props.onChangeText('3'));
      expect(useWater(tree).props.accessibilityState.checked).toBe(true);
      await act(async () => useWater(tree).props.onPress());
      expect([field(tree, 'Ingredient 2 amount').props.value, field(tree, 'Ingredient 2 unit').props.value]).toEqual(['', '']);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('a unitless suggestion saves without an old unit, and undo restores the unit', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1] = { name: 'Water', quantity: null, unit: 'cup', siteSuggestion: { quantity: '1', unit: null, site } };
    const tree = await openEditor(value);
    const use = () => host(tree, 'TouchableOpacity', props => props.accessibilityRole === 'checkbox' && props.accessibilityLabel === `Use 1 from ${site} for Water`)[0];
    try {
      await openRow(tree, 'Ingredient 2');
      await act(async () => use().props.onPress());
      expect([field(tree, 'Ingredient 2 amount').props.value, field(tree, 'Ingredient 2 unit').props.value]).toEqual(['1', '']);
      expect((await saveEditor(tree)).components[0].ingredients[1]).toMatchObject({ quantity: '1', unit: null });
      await act(async () => use().props.onPress());
      expect([field(tree, 'Ingredient 2 amount').props.value, field(tree, 'Ingredient 2 unit').props.value]).toEqual(['', 'cup']);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('a placeholder amount such as "unknown" still shows and keeps the suggestion', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1].quantity = 'unknown';
    const tree = await openEditor(value);
    try {
      await openRow(tree, 'Ingredient 2');
      expect(JSON.stringify(tree.toJSON())).toContain(`From ${site} · 3 cups`);
      expect((await saveEditor(tree)).components[0].ingredients[1].siteSuggestion).toEqual({ quantity: '3', unit: 'cups', site });
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, an explicit "No unit" survives using a unitless suggestion', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1] = { name: 'Water', quantity: null, unit: 'cups', siteSuggestion: { quantity: '1', unit: null, site } };
    const tree = await render(value);
    try {
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'No unit for Water')[0].props.onPress());
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === `Use 1 from ${site} for Water`)[0].props.onPress());
      expect(field(tree, 'Unit for Water').props.value).toBe('');
      await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
      expect(mocks.editRecipe.mock.calls[0][1].components[0].ingredients[1]).toMatchObject({ quantity: '1', unit: null });
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, a typed amount with a stored unit is not mistaken for the unitless suggestion', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1] = { name: 'Water', quantity: null, unit: 'cups', siteSuggestion: { quantity: '1', unit: null, site } };
    const tree = await render(value);
    const use = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === `Use 1 from ${site} for Water`)[0];
    try {
      await act(async () => field(tree, 'Amount for Water').props.onChangeText('1'));
      expect(field(tree, 'Unit for Water').props.value).toBe('cups');
      expect(use().props.accessibilityState.checked).toBe(false);
      await act(async () => use().props.onPress());  // Applies the suggestion rather than clearing the amount.
      expect([field(tree, 'Amount for Water').props.value, field(tree, 'Unit for Water').props.value]).toEqual(['1', '']);
      expect(use().props.accessibilityState.checked).toBe(true);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('moving a blank ingredient to another part drops its suggestion, so the other part cannot accept it', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components.push({ name: 'Sauce', steps: ['Stir.'], ingredients: [{ name: 'Soy', quantity: '1', unit: 'tbsp' }] } as any);
    const tree = await openEditor(value);
    try {
      await openRow(tree, 'Ingredient 2');
      expect(JSON.stringify(tree.toJSON())).toContain(`From ${site} · 3 cups`);
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'Part: Main. Move ingredient 2 to another part')[0].props.onPress());
      const [sheet, choose] = mocks.choose.mock.calls.at(-1)!;
      expect(sheet.options).toEqual(['Sauce', 'Cancel']);
      await act(async () => choose(0));
      expect(JSON.stringify(tree.toJSON())).not.toContain(`From ${site} · 3 cups`);
      expect(rowLabel(tree, 'Ingredient 2')).toBe('Ingredient 2, Salt, Suggested: 1 tsp'); // Salt stays in Main.
      const saved = await saveEditor(tree);
      const water = saved.components.flatMap((component: any) => component.ingredients).find((item: any) => item.name === 'Water');
      expect(water).toMatchObject({ quantity: null, siteSuggestion: null });
      expect(saved.components[1].ingredients.map((item: any) => item.name)).toEqual(['Soy', 'Water']);
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, a unit-only "No unit" correction counts as an unsaved change and is saved', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1] = { name: 'Water', quantity: null, unit: 'cups', siteSuggestion: { quantity: '1', unit: null, site } };
    const tree = await render(value);
    try {
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'No unit for Water')[0].props.onPress());
      expect(host(tree, 'Button', props => props.title === 'Done')).toHaveLength(0);
      await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
      expect(mocks.editRecipe).toHaveBeenCalledOnce();
      expect(mocks.editRecipe.mock.calls[0][1].components[0].ingredients[1]).toMatchObject({ quantity: null, unit: null });
      expect(mocks.close).toHaveBeenCalledOnce();
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, tapping "No unit" on an ingredient with no unit changes nothing', async () => {
    const tree = await render(makeLinkedRecipe()); // Water has no unit stored.
    const edit = () => host(tree, 'TouchableOpacity').find(node => node.findAllByType('Text' as any)
      .some(text => text.props.children === 'Edit other recipe details'))!;
    try {
      expect(edit().props.disabled).toBe(false);
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'No unit for Water')[0].props.onPress());
      expect(host(tree, 'Button', props => props.title === 'Save changes')).toHaveLength(0);
      expect(host(tree, 'Button', props => props.title === 'Done')).toHaveLength(1);
      expect(edit().props.disabled).toBe(false);
      await act(async () => { host(tree, 'Button', props => props.title === 'Done')[0].props.onPress(); });
      expect(mocks.editRecipe).not.toHaveBeenCalled();
      expect(mocks.close).toHaveBeenCalledOnce();
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, a pending unit change keeps its controls on screen after the amount is erased', async () => {
    const value = structuredClone(recipe); // No site suggestion: the unit controls need a typed amount.
    const tree = await render(value);
    try {
      expect(field(tree, 'Unit for Water')).toBeUndefined();
      await act(async () => field(tree, 'Amount for Water').props.onChangeText('2'));
      await act(async () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === 'No unit for Water')[0].props.onPress());
      await act(async () => field(tree, 'Amount for Water').props.onChangeText(''));
      expect(field(tree, 'Unit for Water')).toBeDefined();
      expect(host(tree, 'Button', props => props.title === 'Save changes')).toHaveLength(1);
      // Putting the saved unit back is no change, so the controls and the unsaved state go away.
      await act(async () => field(tree, 'Unit for Water').props.onChangeText('cups'));
      expect(host(tree, 'Button', props => props.title === 'Done')).toHaveLength(1);
      expect(field(tree, 'Unit for Water')).toBeUndefined();
    } finally {
      await act(async () => tree.unmount());
    }
  });

  it('in Check details, an unconfirmed estimate unit keeps a typed amount unchecked', async () => {
    const value = makeLinkedRecipe();
    value.extracted.components[0].ingredients[1] = {
      name: 'Water', quantity: null, unit: null,
      quantityEstimate: { quantity: '2', unit: 'tbsp', reason: 'For the sauce.' },
      siteSuggestion: { quantity: '1', unit: null, site },
    };
    value.extraction_evidence = { version: 2, assessment: { issues: [
      { code: 'estimated_quantity', path: 'components.0.ingredients.1.quantity', message: 'AI estimated this amount.' },
    ] } };
    const tree = await render(value);
    const use = () => host(tree, 'TouchableOpacity', props => props.accessibilityLabel === `Use 1 from ${site} for Water`)[0];
    try {
      await act(async () => field(tree, 'Amount for Water').props.onChangeText('1'));
      expect(use().props.accessibilityState.checked).toBe(false);
      await act(async () => use().props.onPress());
      expect(use().props.accessibilityState.checked).toBe(true);
      await act(async () => { host(tree, 'Button', props => props.title === 'Save changes')[0].props.onPress(); });
      expect(mocks.alert).not.toHaveBeenCalled();
      expect(mocks.editRecipe.mock.calls[0][1].components[0].ingredients[1]).toMatchObject({ quantity: '1', unit: null });
    } finally {
      await act(async () => tree.unmount());
    }
  });
});
