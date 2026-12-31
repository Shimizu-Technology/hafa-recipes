vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/hooks/useOfflineLease', () => ({ useRecipeOwnerGeneration: () => JSON.stringify(['subject', mocks.ownerId, 'fixture', 0]) }));
const scanFiles = vi.hoisted(() => new Set<string>());
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'file:///private' },
  Directory: class { uri: string; constructor(...parts: string[]) { this.uri = parts.join('/') + '/'; } },
  File: class { constructor(public uri: string) {} get exists() { return scanFiles.has(this.uri); } delete() { scanFiles.delete(this.uri); } },
}));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { write: vi.fn(async () => undefined), read: vi.fn(async () => ({ captureId: mocks.params.captureId })), lease: (owner: string) => ({ owner }), remove: vi.fn(async () => undefined) } }));
vi.mock('@/lib/importInbox', () => ({ importInbox: { patch: mocks.patchInbox } }));
vi.mock('@/hooks/useImportInbox', () => ({ useImportInbox: () => ({ ownerId: mocks.ownerId, entries: mocks.entries.filter((entry) => entry.state !== 'accepted') }) }));
import { recoverFailedCaptureSave } from '@/lib/captureSaveRecovery';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  ownerId: 'owner-a',
  entries: [] as any[], patchInbox: vi.fn(),
  alert: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  requestPublishing: vi.fn(async () => true),
  didChoosePrivate: true,
  save: vi.fn(async (params: { is_public: boolean }) => ({
    id: 'recipe-1',
    is_public: params.is_public,
  })),
  params: {
    recipe: '',
    originalPages: undefined as string | undefined, savedRecipeId: undefined as string | undefined,
    captureOwnerId: undefined as string | undefined,
    saveFailed: undefined as string | undefined,
    captureId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    saveErrorKind: undefined as string | undefined,
    saveErrorMessage: undefined as string | undefined,
    location: 'Guam',
    isPublic: 'false',
    sourceType: 'photo' as 'photo' | 'text',
  },
}));

vi.mock('expo-crypto', () => ({ randomUUID: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);

  return {
    Alert: { alert: mocks.alert },
    ScrollView: host('ScrollView'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    TouchableOpacity: host('TouchableOpacity'),
    View: host('NativeView'),
  };
});

vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => true }));
vi.mock('expo-router', () => {
  const Stack = () => null;
  Stack.Screen = () => null;
  return {
    Stack,
    useLocalSearchParams: () => mocks.params,
    useRouter: () => ({ back: mocks.back, replace: mocks.replace }),
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    Button: ({ title, ...props }: { title: string }) =>
      ReactModule.createElement('Button', props, title),
    Text: host('ThemedText'),
    View: host('ThemedView'),
    useColors: () => ({
      background: '#fff',
      backgroundElevated: '#fffdf8',
      backgroundSecondary: '#f7f2e8',
      border: '#ddd',
      accent: '#b94722',
      accentSoft: '#fbe8de',
      text: '#111',
      textMuted: '#666',
      textSecondary: '#555',
      tint: '#5DD3B6', onTint: '#00261F',
      warning: '#f4b942',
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
  fontFamily: { displaySemibold: 'Fraunces' },
  fontSize: { xs: 10, sm: 12, md: 14, lg: 18, xl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { md: 8, lg: 12 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24 },
}));
vi.mock('@/hooks/useRecipes', () => ({
  useSaveCapturedRecipe: () => ({ mutateAsync: mocks.save }),
}));
vi.mock('@/hooks/usePublishingDisclosure', () => ({
  usePublishingDisclosure: () => ({ requestPublishing: mocks.requestPublishing, didChoosePrivate: () => mocks.didChoosePrivate, isCheckingDisclosure: false }),
}));
vi.mock('@/lib/ocrReview', () => ({
  getOcrPublishDisclosure: () => ({
    title: 'Red Rice',
    ingredientCount: 0,
    instructionCount: 0,
    hasPhoto: false,
    hasSourceLink: false,
    contributorName: 'your contributor name',
  }),
  hasOcrNutrition: () => true,
}));
vi.mock('@/lib/recipePublishing', () => ({ formatPublishDisclosure: vi.fn(() => 'Preview') }));

import OCRReviewScreen from '../app/ocr-review';

const warning = 'The amount for chicken was unclear. Check it before saving.';
const baseRecipe = {
  title: 'Red Rice',
  components: [],
  tags: ['Dinner'],
  nutrition: { perServing: { calories: 220 } },
};

/** Render the screen after its route payload has populated local state. */
async function renderRecipe(confidence: Record<string, unknown>): Promise<ReactTestRenderer> {
  mocks.params.recipe = JSON.stringify({ ...baseRecipe, ...confidence });
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(React.createElement(OCRReviewScreen));
  });
  return renderer!;
}

/** Find only host text nodes containing the conditional confidence warning. */
function confidenceWarnings(renderer: ReactTestRenderer) {
  const themedTextType = 'ThemedText' as unknown as React.ComponentType;
  return renderer.root.findAllByType(themedTextType).filter(
    (node) => node.props.children === warning,
  );
}

describe('OCRReviewScreen confidence notice', () => {
  beforeEach(() => {
    mocks.didChoosePrivate = true;
    mocks.ownerId = 'owner-a'; mocks.entries = []; mocks.patchInbox.mockReset();
    mocks.patchInbox.mockImplementation(async (id: string, patch: Record<string, unknown>) => { mocks.entries = mocks.entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry); });
    mocks.alert.mockClear();
    mocks.back.mockClear();
    mocks.replace.mockClear();
    mocks.requestPublishing.mockReset();
    mocks.requestPublishing.mockResolvedValue(true);
    mocks.save.mockReset();
    mocks.save.mockImplementation(async (params) => ({ id: 'recipe-1', is_public: params.is_public }));
    mocks.params.originalPages = undefined; mocks.params.captureOwnerId = undefined;
    mocks.params.isPublic = 'false';
    mocks.params.saveFailed = undefined;
    mocks.params.saveErrorKind = undefined;
    mocks.params.saveErrorMessage = undefined;
    mocks.params.sourceType = 'photo';
  });

  it('shows the model warning when both confidence fields are present', async () => {
    const renderer = await renderRecipe({ lowConfidence: true, confidenceWarning: warning });

    expect(confidenceWarnings(renderer)).toHaveLength(1);
  });

  it('explains pasted-text handling for text captures', async () => {
    mocks.params.sourceType = 'text';
    const renderer = await renderRecipe({ lowConfidence: false });
    const themedTextType = 'ThemedText' as unknown as React.ComponentType;
    const copy = renderer.root.findAllByType(themedTextType).flatMap(
      (node) => typeof node.props.children === 'string' ? [node.props.children] : [],
    );

    expect(copy).toContain(
      'AI can misunderstand copied formatting or missing context. Håfa Recipes does not store the original pasted text with your saved recipe.',
    );
  });

  it.each([
    ['the low-confidence flag is absent', { confidenceWarning: warning }],
    ['the warning is absent', { lowConfidence: true }],
  ])('hides the confidence notice when %s', async (_label, confidence) => {
    const renderer = await renderRecipe(confidence);

    expect(confidenceWarnings(renderer)).toHaveLength(0);
  });
});

describe('OCRReviewScreen visibility', () => {
  beforeEach(() => {
    mocks.didChoosePrivate = true;
    mocks.ownerId = 'owner-a'; mocks.entries = []; mocks.patchInbox.mockReset();
    mocks.patchInbox.mockImplementation(async (id: string, patch: Record<string, unknown>) => { mocks.entries = mocks.entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry); });
    mocks.alert.mockClear();
    mocks.back.mockClear();
    mocks.replace.mockClear();
    mocks.requestPublishing.mockReset();
    mocks.requestPublishing.mockResolvedValue(true);
    mocks.save.mockReset();
    mocks.save.mockImplementation(async (params) => ({ id: 'recipe-1', is_public: params.is_public }));
    mocks.params.originalPages = undefined; mocks.params.captureOwnerId = undefined;
    mocks.params.isPublic = 'false';
    mocks.params.saveFailed = undefined;
    mocks.params.saveErrorKind = undefined;
    mocks.params.saveErrorMessage = undefined;
    mocks.params.sourceType = 'text';
  });

  it('preserves the explicit private choice and opens the saved recipe', async () => {
    const renderer = await renderRecipe({ lowConfidence: false });
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find((node) => node.props.children === 'Save Private Recipe');

    await act(async () => submit!.props.onPress());

    expect(mocks.requestPublishing).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      source_type: 'text',
      is_public: false,
    }));
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('requires publishing confirmation and sends an explicit public save', async () => {
    const renderer = await renderRecipe({ lowConfidence: false });
    const publicOption = renderer.root.findAllByType(
      'TouchableOpacity' as unknown as React.ComponentType,
    ).find((node) => node.props.accessibilityLabel === 'Public in Discover');

    await act(async () => publicOption!.props.onPress());

    expect(publicOption!.props.accessibilityState.checked).toBe(true);
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find((node) => node.props.children === 'Publish Recipe');
    await act(async () => submit!.props.onPress());

    expect(mocks.requestPublishing).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ is_public: true }));
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('keeps the recipe private when publishing confirmation is declined', async () => {
    mocks.requestPublishing.mockResolvedValueOnce(false);
    const renderer = await renderRecipe({ lowConfidence: false });
    const publicOption = renderer.root.findAllByType(
      'TouchableOpacity' as unknown as React.ComponentType,
    ).find((node) => node.props.accessibilityLabel === 'Public in Discover');

    await act(async () => publicOption!.props.onPress());

    expect(publicOption!.props.accessibilityState.checked).toBe(false);
    expect(renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .some((node) => node.props.children === 'Save Private Recipe')).toBe(true);
  });

  it('saves privately on Keep private instead of discarding the save', async () => {
    mocks.params.isPublic = 'true';
    mocks.requestPublishing.mockResolvedValueOnce(false);
    const renderer = await renderRecipe({});
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Publish Recipe')!;
    await act(async () => submit.props.onPress());
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ is_public: false }));
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
    await act(async () => renderer.unmount());
  });

  it('keeps the review open without saving when publication is cancelled', async () => {
    mocks.params.isPublic = 'true'; mocks.didChoosePrivate = false;
    mocks.requestPublishing.mockResolvedValueOnce(false);
    const renderer = await renderRecipe({});
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Publish Recipe')!;
    await act(async () => submit.props.onPress());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('hydrates a public route choice before the review is saved', async () => {
    mocks.params.isPublic = 'true';
    const renderer = await renderRecipe({ lowConfidence: false });
    const publicOption = renderer.root.findAllByType(
      'TouchableOpacity' as unknown as React.ComponentType,
    ).find((node) => node.props.accessibilityLabel === 'Public in Discover');

    expect(publicOption!.props.accessibilityState.checked).toBe(true);
    expect(renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .some((node) => node.props.children === 'Publish Recipe')).toBe(true);
  });
  it('retries a failed save without a tags or nutrition prompt', async () => {
    mocks.params.saveFailed = 'true';
    const renderer = await renderRecipe({ tags: [], nutrition: null, components: [{ ingredients: [{ name: 'rice' }], steps: ['Cook rice.'] }] });
    const number = renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType).find(node => node.props.children === 1)!;
    expect(Object.assign({}, ...[number.props.style].flat(Infinity)).color).toBe('#00261F');
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Retry Save')!;
    await act(async () => submit.props.onPress());
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ is_public: false, source_type: 'text' }));
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('retires the matching recovered inbox capture before navigating after a successful save', async () => {
    mocks.entries = [{ id: mocks.params.captureId, ownerId: 'owner-a', state: 'waiting' }];
    const renderer = await renderRecipe({});
    await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Save Private Recipe')!.props.onPress());
    expect(mocks.patchInbox).toHaveBeenCalledExactlyOnceWith(mocks.params.captureId, { state: 'accepted', recipeId: 'recipe-1', error: undefined });
    expect(mocks.entries[0]).toMatchObject({ ownerId: 'owner-a', state: 'accepted', recipeId: 'recipe-1' });
    expect(mocks.patchInbox.mock.invocationCallOrder[0]).toBeLessThan(mocks.replace.mock.invocationCallOrder[0]);
    await act(async () => renderer.unmount());
  });

  it('does not retire a similarly identified capture owned by another account', async () => {
    mocks.entries = [{ id: mocks.params.captureId, ownerId: 'owner-b', state: 'waiting' }];
    const renderer = await renderRecipe({});
    await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Save Private Recipe')!.props.onPress());
    expect(mocks.patchInbox).not.toHaveBeenCalled(); expect(mocks.entries[0].state).toBe('waiting');
    await act(async () => renderer.unmount());
  });

  it('does not navigate a recovered save after the account changes during its inbox write', async () => {
    mocks.entries = [{ id: mocks.params.captureId, ownerId: 'owner-a', state: 'waiting' }];
    let finish!: () => void;
    mocks.patchInbox.mockImplementationOnce(async (_id: string, patch: Record<string, unknown>) => {
      await new Promise<void>((resolve) => { finish = resolve; });
      mocks.entries[0] = { ...mocks.entries[0], ...patch };
    });
    const renderer = await renderRecipe({});
    let submit!: Promise<void>;
    await act(async () => { submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Save Private Recipe')!.props.onPress(); });
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<OCRReviewScreen />));
    await act(async () => { finish(); await submit; });
    expect(mocks.entries[0]).toMatchObject({ ownerId: 'owner-a', state: 'accepted', recipeId: 'recipe-1' });
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('does not navigate A save results into B after an account switch', async () => {
    let finish!: (value: { id: string; is_public: boolean }) => void;
    mocks.save.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const renderer = await renderRecipe({});
    let submit!: Promise<void>;
    await act(async () => { submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Save Private Recipe')!.props.onPress(); });
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<OCRReviewScreen />));
    await act(async () => { finish({ id: 'recipe-a', is_public: false }); await submit; });
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('keeps one capture ID across retries and blocks edits while the first outcome is unknown', async () => {
    mocks.params.saveFailed = 'true';
    mocks.save.mockRejectedValueOnce(new Error('Still offline'));
    const renderer = await renderRecipe({});
    const retry = () => renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Retry Save')!;
    const publicOption = renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Public in Discover')!;
    expect(publicOption.props.accessibilityState.disabled).toBe(true);
    await act(async () => publicOption.props.onPress());
    await act(async () => retry().props.onPress());
    await act(async () => retry().props.onPress());
    expect(mocks.save).toHaveBeenCalledTimes(2);
    const { requestGuard: firstGuard, ...firstInput } = mocks.save.mock.calls[0][0] as any;
    const { requestGuard: secondGuard, ...secondInput } = mocks.save.mock.calls[1][0] as any;
    expect(firstGuard).toBeTypeOf('function'); expect(secondGuard).toBeTypeOf('function');
    expect(firstInput).toEqual(secondInput);
    expect(mocks.save.mock.calls[1][0]).toMatchObject({
      capture_id: mocks.params.captureId, is_public: false,
    });
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
    const { privateRecipeDrafts } = await import('@/lib/privateRecipeDrafts');
    expect(privateRecipeDrafts.remove).toHaveBeenCalledWith(expect.objectContaining({ owner: 'owner-a' }), 'recovery', expect.objectContaining({ captureId: mocks.params.captureId }));
    // The store retires a scan receipt only when its pages match this recovery.
  });

  it('shows the validation cause and offers Edit instead of retrying a rejected payload', async () => {
    mocks.params.saveFailed = 'true';
    mocks.params.saveErrorKind = 'invalid';
    mocks.params.saveErrorMessage = 'Invalid extracted recipe draft';
    const renderer = await renderRecipe({});
    expect(renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType)
      .some(node => node.props.children === 'Invalid extracted recipe draft')).toBe(true);
    expect(renderer.root.findAllByType('Button' as unknown as React.ComponentType)).toHaveLength(0);
    const edit = renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => node.findAllByType('ThemedText' as unknown as React.ComponentType)
        .some(label => label.props.children === 'Edit'))!;
    await act(async () => edit.props.onPress());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/edit-capture', params: expect.objectContaining({ captureId: mocks.params.captureId }) }));
  });

  it('explains an expired session instead of silently presenting a generic retry', async () => {
    mocks.save.mockRejectedValueOnce({ response: { status: 401 } });
    const renderer = await renderRecipe({});
    const submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType)[0];
    await act(async () => submit.props.onPress());
    expect(mocks.alert).toHaveBeenCalledWith('Save failed', 'Sign in again before retrying this save.');
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('keeps originals through manual save upload failure, OCR retry failure and confirmed cleanup', async () => {
    const values = new Map<string, string>();
    const { createPrivateRecipeDrafts } = await vi.importActual<typeof import('@/lib/privateRecipeDrafts')>('@/lib/privateRecipeDrafts');
    const drafts = createPrivateRecipeDrafts({ getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => { values.set(key, value); },
      removeItem: async (key: string) => { values.delete(key); }, getAllKeys: async () => [...values.keys()] } as any);
    const { privateRecipeDrafts } = await import('@/lib/privateRecipeDrafts');
    const lease = drafts.lease('owner-a');
    const uri = 'file:///private/private-recipe-drafts/owner-a/page.jpg'; scanFiles.add(uri);
    const original_pages = [{ uri }];
    await drafts.write(lease, 'scan', { selectedImages: original_pages });
    const leaseSpy = vi.spyOn(privateRecipeDrafts, 'lease').mockImplementation(owner => drafts.lease(owner));
    vi.mocked(privateRecipeDrafts.write).mockImplementation((owner, kind, value) => drafts.write(owner, kind, value));
    const route = await recoverFailedCaptureSave(new Error('503'), { capture_id: mocks.params.captureId, original_pages, extracted: baseRecipe, source_type: 'photo', is_public: false },
      { ownerId: 'owner-a', recipe: { source_type: 'photo' } }, () => {}, async () => {});
    expect(route.params.originalPages).toBe(JSON.stringify(original_pages));
    Object.assign(mocks.params, route.params); mocks.replace.mockClear();
    vi.mocked(privateRecipeDrafts.read).mockImplementation((owner, kind) => drafts.read(owner, kind));
    vi.mocked(privateRecipeDrafts.remove).mockImplementation((owner, kind, expected) => drafts.remove(owner, kind, expected));
    mocks.save.mockImplementation(async (request: any) => {
      expect(request.original_pages).toEqual(original_pages); expect(scanFiles.has(uri)).toBe(true);
      if (mocks.save.mock.calls.length === 1) throw new Error('503');
      return { id: 'recipe-1', is_public: false };
    });
    const renderer = await renderRecipe({});
    try {
      const retry = () => renderer.root.findAllByType('Button' as any).find(node => node.props.children === 'Retry Save')!;
      await act(async () => retry().props.onPress());
      expect(scanFiles.has(uri)).toBe(true); expect(await drafts.read(lease, 'recovery')).not.toBeNull();
      await act(async () => retry().props.onPress());
      expect(mocks.replace).toHaveBeenCalledWith('/recipe/recipe-1');
      expect(await drafts.read(lease, 'recovery')).toBeNull(); expect(await drafts.read(lease, 'scan')).toBeNull();
      expect(scanFiles.has(uri)).toBe(false);
    } finally { await act(async () => renderer.unmount()); leaseSpy.mockRestore(); vi.mocked(privateRecipeDrafts.write).mockImplementation(async () => undefined); vi.mocked(privateRecipeDrafts.read).mockImplementation(async () => ({ captureId: mocks.params.captureId })); vi.mocked(privateRecipeDrafts.remove).mockImplementation(async () => undefined); }
  });

});

it('offers an explicit way to keep the saved recipe after permanent page rejection without re-uploading', async () => {
  mocks.params.savedRecipeId = 'already-saved'; mocks.params.saveFailed = 'true'; mocks.params.saveErrorKind = 'pages';
  mocks.params.saveErrorMessage = 'Your recipe is saved, but these pages could not be kept.';
  mocks.params.captureId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  mocks.save.mockClear(); mocks.replace.mockClear();
  const { privateRecipeDrafts } = await import('@/lib/privateRecipeDrafts');
  vi.mocked(privateRecipeDrafts.read).mockImplementation(async () => ({ captureId: mocks.params.captureId }));
  vi.mocked(privateRecipeDrafts.remove).mockImplementation(async () => undefined);
  const renderer = await renderRecipe({});
  try {
    const buttons = renderer.root.findAllByType('Button' as any);
    expect(buttons.some(node => node.props.children === 'Retry Save')).toBe(false);
    await act(async () => buttons.find(node => node.props.children === 'Continue without original pages')!.props.onPress());
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => mocks.alert.mock.calls.at(-1)![2].find((button: any) => button.text === 'Continue without pages').onPress());
    expect(mocks.replace).toHaveBeenCalledWith('/recipe/already-saved'); expect(mocks.save).not.toHaveBeenCalled();
  } finally { await act(async () => renderer.unmount()); mocks.params.savedRecipeId = undefined; }
});
