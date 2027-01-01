vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/hooks/useKeepEdits', () => ({ useKeepEdits: vi.fn() }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => JSON.stringify(['subject', mocks.ownerId, 'fixture', 0]) }));
vi.mock('@/hooks/useRecipeQuery', async () => {
  const query = await import('@tanstack/react-query');
  return { useRecipeMutation: query.useMutation, useRecipeQueryClient: query.useQueryClient };
});
vi.mock('@/lib/privateRecipeDrafts', () => ({ preserveDraftImage: vi.fn(async (_owner: string, uri: string) => uri), privateRecipeDrafts: { assert: vi.fn(), lease: (owner: string) => ({ owner }), write: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) } }));
vi.mock('@/hooks/usePrivateRecipeDraft', () => ({ usePrivateRecipeDraft: () => ({ available: null, ready: true, error: null, flush: vi.fn(), finish: vi.fn(async () => undefined), resume: vi.fn(), discard: vi.fn() }) }));
vi.mock('@/hooks/useImportInbox', () => ({ useImportInbox: () => ({ ownerId: mocks.ownerId, entries: [] }) }));
vi.mock('@/hooks/useImportPreferences', () => ({ useImportPreferences: () => mocks.accountDefault }));
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  ownerId: 'owner-a' as string | null,
  accountDefault: { ready: true, isPublic: true },
  alert: vi.fn(),
  isPending: false,
  back: vi.fn(),
  createManualRecipe: vi.fn(async (payload: { is_public: boolean }) => ({
    id: 'recipe-1',
    is_public: payload.is_public,
  })),
  replace: vi.fn(),
  requestPublishing: vi.fn(async () => true),
  params: {
    initialData: JSON.stringify({
      title: 'Red Rice',
      ingredients: [{ name: 'rice', quantity: '2', unit: 'cups' }],
      steps: ['Cook the rice.'],
      tags: ['Dinner'],
    }),
    isPublic: 'false',
    captureSource: 'text',
    initialImageUri: undefined as string | undefined,
  },
}));

vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => true }));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: mocks.alert },
    Image: host('Image'),
    AccessibilityInfo: { announceForAccessibility: vi.fn() }, ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
    Keyboard: { dismiss: vi.fn(), addListener: () => ({ remove: vi.fn() }) },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'ios' },
    ScrollView: host('ScrollView'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    TextInput: host('TextInput'),
    TouchableOpacity: host('TouchableOpacity'),
    View: host('NativeView'),
  };
});
vi.mock('expo-router', async () => {
  const ReactModule = await import('react');
  const Screen = ({ options }: {
    options: { headerRight?: () => React.ReactNode };
  }) => ReactModule.createElement('StackScreen', null, options.headerRight?.());
  const Stack = () => null;
  Stack.Screen = Screen;
  return {
    Stack,
    useLocalSearchParams: () => mocks.params,
    useRouter: () => ({ back: mocks.back, replace: mocks.replace }),
  };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock('expo-image-picker', () => ({
  MediaTypeOptions: { Images: 'Images' },
  launchCameraAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn(),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@tanstack/react-query', () => ({
  useMutation: (options: {
    mutationFn: (variables: { requestedPublic: boolean; originalOwner: string | null }) => Promise<unknown>;
    onSuccess: (result: unknown) => void;
    onError: (error: Error) => void;
  }) => ({
    isPending: mocks.isPending,
    mutate: (variables: { requestedPublic: boolean; originalOwner: string | null }) => {
      void options.mutationFn(variables).then(options.onSuccess).catch(options.onError);
    },
  }),
  useQueryClient: () => ({}),
}));
vi.mock('@/components/UnitPicker', () => ({ UnitPicker: 'UnitPicker' }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return { TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),
    Text: host('ThemedText'),
    View: host('ThemedView'),
    useColors: () => ({
      background: '#fff',
      backgroundSecondary: '#f7f2e8',
      border: '#ddd',
      error: '#b42318',
      text: '#111',
      textMuted: '#666',
      textSecondary: '#555',
      tint: '#5DD3B6', onTint: '#00261F',
    }),
  };
});
vi.mock('@/components/RecipeVisibilitySelector', async () => {
  const ReactModule = await import('react');
  return {
    RecipeVisibilitySelector: ({ value, onChange, disabled }: {
      value: 'private' | 'public';
      onChange: (value: 'private' | 'public') => void;
      disabled?: boolean;
    }) => ReactModule.createElement(
      'NativeView',
      null,
      ReactModule.createElement('TouchableOpacity', {
        accessibilityLabel: 'Private',
        accessibilityState: { checked: value === 'private', disabled },
        onPress: () => onChange('private'),
      }),
      ReactModule.createElement('TouchableOpacity', {
        accessibilityLabel: 'Public in Discover',
        accessibilityState: { checked: value === 'public', disabled },
        onPress: () => onChange('public'),
      }),
    ),
  };
});
vi.mock('@/constants/Colors', () => ({
  layout: { margin: 20 },
  fontSize: { xs: 10, sm: 12, md: 14, lg: 18, xl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { sm: 4, md: 8, lg: 12 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
}));
vi.mock('@/hooks/usePublishingDisclosure', () => ({
  usePublishingDisclosure: () => ({
    requestPublishing: mocks.requestPublishing,
    didChoosePrivate: () => true,
    isCheckingDisclosure: false,
  }),
}));
vi.mock('@/hooks/useRecipes', () => ({
  invalidateCreatedRecipeQueries: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  api: {
    createManualRecipe: mocks.createManualRecipe,
    estimateNutrition: vi.fn(),
    suggestTags: vi.fn(),
  },
}));
vi.mock('@/lib/recipePublishing', () => ({
  formatPublishDisclosure: vi.fn(() => 'Preview'),
}));

vi.mock('@/components/NutritionPanel', () => ({ NutritionPanel: () => null }));
import { getToast } from '@/lib/toast';
import AddRecipeScreen from '../app/add-recipe';

/** Render a valid imported recipe so the test can focus on visibility behavior. */
async function renderRecipe(): Promise<ReactTestRenderer> {
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(<AddRecipeScreen />);
  });
  return renderer!;
}

/** Find the explicit visibility option exposed by the shared selector. */
function visibilityOption(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
    .find((node) => node.props.accessibilityLabel === label)!;
}

/** Rows open one at a time: taps the closed one that starts with these words. */
async function openRow(renderer: ReactTestRenderer, label: string) {
  const row = renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
    .find((node) => node.props.accessibilityState?.expanded === false && `${node.props.accessibilityLabel},`.startsWith(`${label},`))!;
  await act(async () => row.props.onPress());
}

/** Find the header save action by its current public/private label. */
function headerAction(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
    .find((node) => node.findAllByType('ThemedText' as unknown as React.ComponentType)
      .some((text) => text.props.children === label))!;
}

describe('AddRecipeScreen visibility', () => {
  beforeEach(() => {
    mocks.ownerId = 'owner-a';
    mocks.params.initialData = JSON.stringify({
      title: 'Red Rice',
      ingredients: [{ name: 'rice', quantity: '2', unit: 'cups' }],
      steps: ['Cook the rice.'],
      tags: ['Dinner'],
    });
    mocks.params.isPublic = 'false';
    mocks.params.captureSource = 'text';
    mocks.params.initialImageUri = undefined;
    mocks.isPending = false;
    mocks.alert.mockClear();
    mocks.back.mockClear();
    mocks.createManualRecipe.mockClear();
    mocks.replace.mockClear();
    mocks.requestPublishing.mockReset();
    mocks.requestPublishing.mockResolvedValue(true);
  });

  it('keeps the Estimate pill the same size while its spinner shows (UI-07)', async () => {
    const { api } = await import('@/lib/api');
    vi.mocked(api.estimateNutrition).mockReturnValue(new Promise(() => {}) as never);
    const renderer = await renderRecipe();
    try {
      const pill = () => renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
        .find((node) => node.props.accessibilityLabel === 'Estimate nutrition')!;
      const label = () => pill().findAllByType('ThemedText' as unknown as React.ComponentType).map((node) => node.props.children);
      expect(label()).toEqual(['Estimate']);
      await act(async () => { void pill().props.onPress(); });
      expect(pill().findAllByType('ActivityIndicator' as unknown as React.ComponentType)).toHaveLength(1);
      // The label stays laid out (hidden) under the spinner, so the pill keeps its width.
      expect(label()).toEqual(['Estimate']);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('has Save in the top bar, which says what is missing and opens it, and saves nothing from the gray examples', async () => {
    mocks.params.initialData = undefined as never; mocks.params.captureSource = undefined as never;
    const renderer = await renderRecipe();
    try {
      const bar = () => renderer.root.findAllByType('StackScreen' as unknown as React.ComponentType)[0].findAllByType('TouchableOpacity' as unknown as React.ComponentType);
      expect(bar().map(node => node.props.accessibilityLabel)).toContain('Save');
      await act(async () => bar().find(node => node.props.accessibilityLabel === 'Save')!.props.onPress());
      expect(mocks.alert).toHaveBeenCalledTimes(1);
      expect(mocks.alert.mock.calls[0][0]).toMatch(/title/i);
      expect(mocks.createManualRecipe).not.toHaveBeenCalled();
      for (const label of ['Servings', 'Prep time', 'Cook time', 'Total time']) {
        const field = renderer.root.findAll(node => node.props.accessibilityLabel === label && node.props.placeholder)[0];
        expect(field.props).toMatchObject({ value: '', placeholder: expect.stringMatching(/^e\.g\. /) });
      }
    } finally { await act(async () => renderer.unmount()); }
  });

  it('publishes only after the public choice is accepted', async () => {
    const renderer = await renderRecipe();

    await act(async () => visibilityOption(renderer, 'Public in Discover').props.onPress());
    await act(async () => headerAction(renderer, 'Publish').props.onPress());

    expect(mocks.requestPublishing).toHaveBeenCalledTimes(1);
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(
      expect.objectContaining({ is_public: true }),
      null, expect.any(Function),
    );
  });

  it('keeps the save private when the public choice is declined', async () => {
    mocks.requestPublishing.mockResolvedValueOnce(false);
    const renderer = await renderRecipe();

    await act(async () => visibilityOption(renderer, 'Public in Discover').props.onPress());
    expect(mocks.requestPublishing).not.toHaveBeenCalled();
    await act(async () => headerAction(renderer, 'Publish').props.onPress());
    expect(visibilityOption(renderer, 'Private').props.accessibilityState.checked).toBe(true);

    expect(mocks.requestPublishing).toHaveBeenCalledTimes(1);
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(
      expect.objectContaining({ is_public: false }),
      null, expect.any(Function),
    );
  });

  it('opens an image draft with no visibility as Private, not Public', async () => {
    mocks.params.isPublic = undefined as unknown as string;
    mocks.params.initialData = undefined as unknown as string;
    mocks.params.captureSource = 'photo';
    mocks.params.initialImageUri = 'file:///recipe-card.jpg';
    const renderer = await renderRecipe();
    expect(visibilityOption(renderer, 'Private').props.accessibilityState.checked).toBe(true);
  });

  it('saves a recovered image-only recipe as an editable private draft', async () => {
    mocks.params.initialData = undefined as unknown as string;
    mocks.params.captureSource = 'photo';
    mocks.params.initialImageUri = 'file:///recipe-card.jpg';
    const renderer = await renderRecipe();
    const titleInput = renderer.root.findAllByType(
      'TextInput' as unknown as React.ComponentType,
    ).find((node) => node.props.placeholder === 'Recipe name')!;

    await act(async () => titleInput.props.onChangeText('Family recipe card'));
    await act(async () => headerAction(renderer, 'Save draft').props.onPress());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.createManualRecipe).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Family recipe card',
        ingredients: [],
        steps: [],
        is_public: false,
        source_type: 'photo',
      }),
      'file:///recipe-card.jpg', expect.any(Function),
    );
  });
  it('preserves an imported AI estimate separately when saving from the fallback editor', async () => {
    const estimate = { quantity: '2', unit: 'cups', reason: 'For this batch.' };
    mocks.params.initialData = JSON.stringify({ title: 'Rice', ingredients: [{ name: 'rice', quantity: null, unit: null, quantityEstimate: estimate }], steps: ['Cook.'] });
    const renderer = await renderRecipe();
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ ingredients: [expect.objectContaining({ quantity: null, quantityEstimate: estimate })] }), null, expect.any(Function));
  });

  it('discards contextual estimates when the user changes the serving count in the fallback editor', async () => {
    const estimate = { quantity: '2', unit: 'cups', reason: 'For this batch.' };
    mocks.params.initialData = JSON.stringify({ title: 'Rice', servings: 4, ingredients: [{ name: 'rice', quantity: null, unit: null, quantityEstimate: estimate }], steps: ['Cook.'] });
    const renderer = await renderRecipe();
    const input = renderer.root.findAllByType('TextInput' as unknown as React.ComponentType).find(node => node.props.value === '4')!;
    await act(async () => input.props.onChangeText('6'));
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ servings: 6, ingredients: [expect.objectContaining({ quantity: null, quantityEstimate: null })] }), null, expect.any(Function));
  });

  it('does not copy an AI unit into source fields when renaming an ingredient', async () => {
    const estimate = { quantity: '2', unit: 'cups', reason: 'For this batch.' };
    mocks.params.initialData = JSON.stringify({ title: 'Rice', ingredients: [{ name: 'rice', quantity: null, unit: null, quantityEstimate: estimate }], steps: ['Cook.'] });
    const renderer = await renderRecipe();
    await openRow(renderer, 'Ingredient 1');
    const input = renderer.root.findAllByType('TextInput' as unknown as React.ComponentType).find(node => node.props.placeholder === 'Ingredient name')!;
    await act(async () => input.props.onChangeText('brown rice'));
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ ingredients: [expect.objectContaining({ name: 'brown rice', quantity: null, unit: null, quantityEstimate: null })] }), null, expect.any(Function));
  });

  it('defaults new entries to public and saves without a tags or nutrition prompt', async () => {
    mocks.params.isPublic = undefined as unknown as string;
    const renderer = await renderRecipe();
    expect(visibilityOption(renderer, 'Public in Discover').props.accessibilityState.checked).toBe(true);
    await act(async () => headerAction(renderer, 'Publish').props.onPress());
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ is_public: true }), null, expect.any(Function));
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
  });

  describe('opened from Discover without a visibility', () => {
    beforeEach(() => {
      mocks.params.isPublic = undefined as unknown as string;
      mocks.params.initialData = undefined as unknown as string;
    });
    const save = (renderer: ReactTestRenderer) => headerAction(renderer, 'Save private') ?? headerAction(renderer, 'Publish');

    it('waits for the signed-in owner and then takes their Private default', async () => {
      mocks.ownerId = null;
      mocks.accountDefault = { ready: true, isPublic: true };
      try {
        const renderer = await renderRecipe();
        expect(visibilityOption(renderer, 'Private').props.accessibilityState).toMatchObject({ checked: true, disabled: true });
        expect(save(renderer).props.disabled).toBe(true);
        mocks.ownerId = 'owner-a';
        mocks.accountDefault = { ready: true, isPublic: false };
        await act(async () => renderer.update(<AddRecipeScreen />));
        expect(visibilityOption(renderer, 'Private').props.accessibilityState).toMatchObject({ checked: true, disabled: false });
        expect(save(renderer).props.disabled).toBe(false);
      } finally { mocks.ownerId = 'owner-a'; mocks.accountDefault = { ready: true, isPublic: true }; }
    });

    it('keeps Save disabled and starts Private while the default is loading', async () => {
      mocks.accountDefault = { ready: false, isPublic: true };
      try {
        const renderer = await renderRecipe();
        expect(visibilityOption(renderer, 'Private').props.accessibilityState.checked).toBe(true);
        expect(save(renderer).props.disabled).toBe(true);
        await act(async () => save(renderer).props.onPress());
        expect(mocks.createManualRecipe).not.toHaveBeenCalled();
      } finally { mocks.accountDefault = { ready: true, isPublic: true }; }
    });

    it('never overwrites a choice made before the default arrives', async () => {
      mocks.accountDefault = { ready: false, isPublic: false };
      try {
        const renderer = await renderRecipe();
        await act(async () => visibilityOption(renderer, 'Public in Discover').props.onPress());
        mocks.accountDefault = { ready: true, isPublic: false };
        await act(async () => renderer.update(<AddRecipeScreen />));
        expect(visibilityOption(renderer, 'Public in Discover').props.accessibilityState.checked).toBe(true);
        expect(save(renderer).props.disabled).toBe(false);
      } finally { mocks.accountDefault = { ready: true, isPublic: true }; }
    });
  });

  it('starts from an account default of Private when opened without a visibility', async () => {
    mocks.params.isPublic = undefined as unknown as string;
    mocks.accountDefault = { ready: true, isPublic: false };
    try {
      const renderer = await renderRecipe();
      expect(visibilityOption(renderer, 'Private').props.accessibilityState.checked).toBe(true);
      await act(async () => headerAction(renderer, 'Save private').props.onPress());
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ is_public: false }), null, expect.any(Function));
    } finally { mocks.accountDefault = { ready: true, isPublic: true }; }
  });

  it('saves once however fast Save is tapped, and can be tapped again after it fails', async () => {
    mocks.createManualRecipe.mockRejectedValueOnce(new Error('Offline'));
    const renderer = await renderRecipe();
    const save = headerAction(renderer, 'Save private');
    await act(async () => { save.props.onPress(); save.props.onPress(); });
    expect(mocks.createManualRecipe).toHaveBeenCalledTimes(1);
    expect(mocks.alert).toHaveBeenCalledWith('Couldn’t save your recipe', 'Offline');
    await act(async () => { save.props.onPress(); save.props.onPress(); });
    expect(mocks.createManualRecipe).toHaveBeenCalledTimes(2);
    await act(async () => renderer.unmount());
  });

  it('asks only for the agreement on a public save, with Save private instead as the way out', async () => {
    mocks.params.isPublic = 'true';
    mocks.requestPublishing.mockResolvedValueOnce(false);
    const renderer = await renderRecipe();
    await act(async () => headerAction(renderer, 'Publish').props.onPress());
    expect(mocks.requestPublishing).toHaveBeenCalledWith(expect.any(String), { agreementOnly: true });
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ is_public: false }), null, expect.any(Function));
  });

});

describe('AddRecipeScreen accessibility', () => {
  beforeEach(() => {
    mocks.ownerId = 'owner-a';
    mocks.params.initialData = JSON.stringify({
      title: 'Red Rice',
      ingredients: [
        { name: 'rice', quantity: '2', unit: 'cups' },
        { name: 'achiote', quantity: '1', unit: 'tbsp' },
      ],
      steps: ['Cook the rice.'],
    });
    mocks.params.isPublic = 'false';
    mocks.params.captureSource = 'text';
    mocks.params.initialImageUri = undefined;
    mocks.isPending = false;
  });

  function button(renderer: ReactTestRenderer, label: string) {
    return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find((node) => node.props.accessibilityLabel === label);
  }

  it('labels the icon-only photo, ingredient, unit, and step controls', async () => {
    const renderer = await renderRecipe();

    expect(button(renderer, 'Add recipe photo')?.props.accessibilityRole).toBe('button');
    await openRow(renderer, 'Ingredient 2');
    for (const label of ['Move ingredient 2 up', 'Move ingredient 2 down', 'Remove ingredient 2', 'Choose a unit for ingredient 2', 'Done with ingredient 2']) {
      expect(button(renderer, label)?.props.accessibilityRole, label).toBe('button');
    }
    // The last one can't go further down, and assistive tech is told so.
    expect(button(renderer, 'Move ingredient 2 down')!.props).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
    // The only step has nothing to move past, and a recipe keeps one.
    await openRow(renderer, 'Step 1');
    expect(button(renderer, 'Move step 1 up')).toBeUndefined();
    expect(button(renderer, 'Remove step 1')).toBeUndefined();

    const save = headerAction(renderer, 'Save private');
    expect(save.props.accessibilityRole).toBe('button');
    expect(save.props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('names the missing part before the publishing question, and leads to it', async () => {
    mocks.params.initialData = JSON.stringify({ title: 'Rice', ingredients: [{ name: 'rice' }], steps: [] });
    mocks.requestPublishing.mockClear(); mocks.createManualRecipe.mockClear(); mocks.alert.mockClear();
    const renderer = await renderRecipe();
    await act(async () => visibilityOption(renderer, 'Public in Discover').props.onPress());
    await act(async () => headerAction(renderer, 'Publish').props.onPress());
    expect(mocks.alert).toHaveBeenCalledWith('Add a step', expect.any(String), expect.any(Array));
    expect(mocks.requestPublishing).not.toHaveBeenCalled();
    expect(mocks.createManualRecipe).not.toHaveBeenCalled();
  });

  it('opens one line at a time, and puts a chosen unit on the right one', async () => {
    const renderer = await renderRecipe();
    const inputs = () => renderer.root.findAllByType('TextInput' as unknown as React.ComponentType).map(node => node.props.accessibilityLabel).filter(label => /name$/.test(label));
    expect(inputs()).toEqual([]);
    await act(async () => button(renderer, 'Add ingredient')!.props.onPress());
    expect(inputs()).toEqual(['Ingredient 3 name']);
    await openRow(renderer, 'Ingredient 1');
    // The line that was added and never typed on is gone again.
    expect(inputs()).toEqual(['Ingredient 1 name']);
    await act(async () => button(renderer, 'Choose a unit for ingredient 1')!.props.onPress());
    const picker = () => renderer.root.findByType('UnitPicker' as unknown as React.ComponentType).props;
    expect(picker()).toMatchObject({ visible: true, value: 'cups' });
    await act(async () => { picker().onChoose('dash'); picker().onClose(); });
    expect(picker().visible).toBe(false);
    mocks.createManualRecipe.mockClear();
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    expect(mocks.createManualRecipe).toHaveBeenCalledWith(expect.objectContaining({ ingredients: [expect.objectContaining({ name: 'rice', unit: 'dash' }), expect.objectContaining({ name: 'achiote', unit: 'tbsp' })] }), null, expect.any(Function));
  });

  it('saves a part for the sauce with its own ingredients and steps, and the whole recipe beside them', async () => {
    const renderer = await renderRecipe();
    const input = (label: string) => renderer.root.findAllByType('TextInput' as unknown as React.ComponentType).find(node => node.props.accessibilityLabel === label)!;
    await act(async () => button(renderer, 'Add a part, for a sauce, filling or side')!.props.onPress());
    await act(async () => input('Name for recipe part 2').props.onChangeText('Finadene'));
    // Named and left empty: said, rather than dropped.
    mocks.createManualRecipe.mockClear(); mocks.alert.mockClear();
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    expect(mocks.alert).toHaveBeenCalledWith('“Finadene” is empty', expect.any(String), expect.any(Array));
    expect(mocks.createManualRecipe).not.toHaveBeenCalled();
    await act(async () => button(renderer, 'Add ingredient to Finadene')!.props.onPress());
    await act(async () => input('Ingredient 3 name').props.onChangeText('soy sauce'));
    await act(async () => button(renderer, 'Add step to Finadene')!.props.onPress());
    await act(async () => input('Step 2').props.onChangeText('Stir.'));
    await act(async () => headerAction(renderer, 'Save private').props.onPress());
    const sent = mocks.createManualRecipe.mock.calls[0][0] as any;
    expect(sent.components.map((part: any) => [part.name, part.ingredients.map((item: any) => item.name), part.steps])).toEqual([['Main', ['rice', 'achiote'], ['Cook the rice.']], ['Finadene', ['soy sauce'], ['Stir.']]]);
    expect([sent.ingredients.map((item: any) => item.name), sent.steps]).toEqual([['rice', 'achiote', 'soy sauce'], ['Cook the rice.', 'Stir.']]);
  });

  it('removes a step once there is more than one, and puts it back with Undo', async () => {
    mocks.params.initialData = JSON.stringify({ title: 'Rice', ingredients: [], steps: ['Rinse.', 'Cook.'] });
    const renderer = await renderRecipe();
    await openRow(renderer, 'Step 1');
    await act(async () => button(renderer, 'Remove step 1')!.props.onPress());
    expect(button(renderer, 'Step 1, Cook.')).toBeDefined();
    expect(getToast()).toMatchObject({ message: 'Step removed', actionLabel: 'Undo' });
    await act(async () => getToast()!.onAction!());
    expect(button(renderer, 'Step 1, Rinse.')).toBeDefined();
    expect(button(renderer, 'Step 2, Cook.')).toBeDefined();
  });

  it('labels the photo control as a change once a photo is attached', async () => {
    mocks.params.initialImageUri = 'file:///recipe-card.jpg';
    const renderer = await renderRecipe();

    expect(button(renderer, 'Change recipe photo')?.props.accessibilityRole).toBe('button');
    expect(button(renderer, 'Add recipe photo')).toBeUndefined();
  });

  it('announces the header save action as busy while saving', async () => {
    mocks.isPending = true;
    const renderer = await renderRecipe();

    const save = button(renderer, 'Saving recipe')!;
    expect(save.props.accessibilityRole).toBe('button');
    expect(save.props.disabled).toBe(true);
    expect(save.props.accessibilityState).toEqual({ disabled: true, busy: true });
    // The label stays laid out (hidden) under the spinner, so the button keeps its height at any text size (UI-07).
    const label = save.findAllByType('ThemedText' as unknown as React.ComponentType)[0];
    expect(label.props.children).toBe('Save private');
    expect(label.props.style).toContainEqual({ opacity: 0 });
    expect(save.findAllByType('ActivityIndicator' as unknown as React.ComponentType)).toHaveLength(1);
  });
});

it('hides imported manual-edit route payloads when their original owner changes', async () => {
 let renderer!: ReactTestRenderer;
 try {
  await act(async()=>{renderer=create(<AddRecipeScreen/>)});
  expect(JSON.stringify(renderer.toJSON())).toContain('Red Rice');
  mocks.ownerId='owner-b';await act(async()=>renderer.update(<AddRecipeScreen/>));
  expect(JSON.stringify(renderer.toJSON())).not.toContain('Red Rice');
 }finally{await act(async()=>renderer.unmount());}
});
