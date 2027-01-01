vi.mock('@/contexts/PublishingConfirmation', () => ({ PublishingConfirmationProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ preserveDraftImage: vi.fn(async (_owner: string, uri: string) => uri), privateRecipeDrafts: { read: vi.fn(async () => null), assert: vi.fn(), lease: (owner: string) => ({ owner }), write: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) } }));
vi.mock('@/hooks/usePrivateRecipeDraft', () => ({ usePrivateRecipeDraft: (owner: string | null, kind: string) => ({ available: !owner ? null : kind === 'scan' ? mocks.scanAvailable : kind === 'manual' ? mocks.manualAvailable : null, ready: mocks.draftsReady, error: null, flush: vi.fn(), finish: vi.fn(async () => undefined), resume: vi.fn(), discard: vi.fn() }) }));
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  draftsReady: true, scanAvailable: null as any, manualAvailable: null as any, platform: 'ios',
  focused: true,
  preferences: { ready: true, isPublic: true, location: 'Guam', update: vi.fn(async () => undefined) },
  pendingCapture: null as any,
  ownerId: 'owner-a' as string | null,
  signedIn: true, authLoaded: true,
  params: { entry: undefined as string | undefined, sharedUrl: undefined as string | undefined, sharedReceiptId: undefined as string | undefined, captureToken: undefined as string | undefined, inboxCaptureId: undefined as string | undefined, show: undefined as string | undefined },
  uuid: vi.fn(),
  setParams: vi.fn(),
  inboxEntries: [] as any[],
  realInbox: false, inboxStorage: null as string | null, inboxHydrated: true,
  removeWaiting: vi.fn(async () => undefined),
  jobs: [] as any[],
  addInbox: vi.fn(async (_entry: any) => undefined),
  claimInbox: vi.fn(async () => undefined),
  pendingShareCount: 0,
  queueChanged: null as null | ((event: { pendingCount: number }) => void),
  getShareIntent: vi.fn(),
  alert: vi.fn(),
  save: vi.fn(async () => ({ id: 'captured-recipe' })),
  checkDuplicate: vi.fn(),
  extraction: {
    jobId: null as string | null,
    requestKey: null as string | null,
    cancel: vi.fn(async (_id?: string) => undefined),
    canRetryStart: false,
    canSaveDraft: false,
    confidenceWarning: null,
    connectionNotice: null,
    currentStep: '',
    elapsedTime: 0,
    error: null as string | null,
    isReady: true,
    isComplete: false,
    isExtracting: false,
    isFailed: false,
    isPreparing: false,
    isRetrying: false,
    jobKind: 'extract',
    lowConfidence: false,
    maxAttempts: 0,
    message: '',
    nextAttemptAt: null,
    progress: 0,
    recipeId: null as string | null,
    requestedIsPublic: false,
    reset: vi.fn(async () => undefined),
    restoreJob: vi.fn(),
    retryPendingStart: vi.fn(),
    saveSourceDraft: vi.fn(),
    sourceLocation: null as string | null,
    sourceNotes: '',
    sourceUrl: '',
    startExtraction: vi.fn(),
    startReExtraction: vi.fn(),
    terminalStatus: null,
  },
  extractMultiple: vi.fn(async (_images: unknown[], _location: string) => ({
    success: false,
    error_code: 'IMAGE_UNSUPPORTED',
    error: 'These images do not show one readable recipe.',
  })),
  launchLibrary: vi.fn(async () => ({
    canceled: false,
    assets: [
      { uri: 'file:///recipe-front.jpg' },
      { uri: 'file:///recipe-back.jpg' },
    ],
  })),
  push: vi.fn(),
  requestPublishing: vi.fn(),
  makePrivate: vi.fn(),
  disclosure: vi.fn(async () => ({ requires_acceptance: true })),
  completedRecipe: undefined as { is_public: boolean } | undefined,
  clipboard: vi.fn(async () => 'https://example.com/copied'),
}));

vi.mock('expo-clipboard', () => ({ getStringAsync: mocks.clipboard }));
vi.mock('@/components/AssistantFloatingButton', () => ({ AskHafaPill: () => null }));
vi.mock('@/components/RecipeChatModal', () => ({ default: () => null }));
vi.mock('expo-crypto', () => ({ randomUUID: mocks.uuid }));
vi.mock('expo-share-intent', () => ({
  ShareIntentModule: {
    addListener: vi.fn((_name: string, callback: (event: { pendingCount: number }) => void) => {
      mocks.queueChanged = callback;
      return { remove: vi.fn(), removeWaiting: mocks.removeWaiting };
    }),
    getPendingShareCount: vi.fn(async () => mocks.pendingShareCount),
    getShareIntent: mocks.getShareIntent,
  },
}));

vi.mock('expo-router/react-navigation', () => ({ useIsFocused: () => true }));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: mocks.alert },
    Image: host('Image'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Keyboard: { dismiss: vi.fn(), isVisible: () => false, addListener: () => ({ remove: vi.fn(), removeWaiting: mocks.removeWaiting }) },
    Modal: (props: Record<string, unknown>) => props.visible ? ReactModule.createElement('Modal', props, props.children as React.ReactNode) : null,
    Linking: { openURL: vi.fn() },
    Platform: { get OS() { return mocks.platform; } },
    ScrollView: host('ScrollView'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    TouchableOpacity: host('TouchableOpacity'),
    View: host('NativeView'),
  };
});
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return {
    useLocalSearchParams: () => mocks.params,
    useRouter: () => ({ push: mocks.push, replace: vi.fn(), setParams: mocks.setParams }),
    useFocusEffect: (callback: () => void) => {
      useEffect(() => { if (mocks.focused) return callback(); }, [callback, mocks.focused]);
    },
  };
});
vi.mock('react-native-safe-area-context', async () => {
  const ReactModule = await import('react');
  const host = (props: Record<string, unknown>) => ReactModule.createElement('SafeAreaView', props, props.children as React.ReactNode);
  return { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }), SafeAreaProvider: host, SafeAreaView: host };
});
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: mocks.signedIn, isLoaded: mocks.authLoaded }) }));
vi.mock('expo-image-picker', () => ({
  launchCameraAsync: vi.fn(),
  launchImageLibraryAsync: mocks.launchLibrary,
  requestCameraPermissionsAsync: vi.fn(async () => ({ status: 'granted' })),
  requestMediaLibraryPermissionsAsync: vi.fn(async () => ({ status: 'denied' })),
}));
vi.mock('expo-linear-gradient', async () => {
  const ReactModule = await import('react');
  return {
    LinearGradient: (props: Record<string, unknown>) =>
      ReactModule.createElement('LinearGradient', props, props.children as React.ReactNode),
  };
});
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    Button: ({ title, ...props }: { title: string }) =>
      ReactModule.createElement('Button', props, title),
    Chip: ({ label, ...props }: { label: string }) =>
      ReactModule.createElement('Chip', props, label),
    Card: host('Card'),
    Input: host('Input'),
    IconButton: host('IconButton'),
    Text: host('ThemedText'),
    TextScaleContext: ReactModule.createContext(1),
    View: host('ThemedView'),
    useColors: () => ({ onTint: '#00261F',
      accent: '#b94722', accentSoft: '#fbe8de', background: '#fff',
      backgroundSecondary: '#f7f2e8', border: '#ddd', error: '#b42318',
      success: '#177245', text: '#111', textMuted: '#666', textSecondary: '#555',
      tint: '#155c52', warning: '#b45309',
    }),
  };
});
vi.mock('@/components/ExtractionProgress', () => ({ default: () => null }));
vi.mock('@/components/SignInBanner', () => ({ SignInBanner: (props: object) => React.createElement('SignInBanner', props) }));
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32 },
  fontFamily: { bold: 'DMSans', display: 'Fraunces', medium: 'DMSans', semibold: 'DMSans' },
  fontSize: { xs: 11, sm: 13, md: 15, lg: 18, xl: 22, xxl: 30, xxxl: 38 },
  fontWeight: { medium: '500', semibold: '600' },
  radius: { sm: 8, md: 14, lg: 20, xl: 28, xxl: 36, full: 9999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/hooks/useImportPreferences', () => ({ useImportPreferences: () => mocks.preferences }));
vi.mock('@/hooks/useRecipes', () => ({
  useCurrentUserIdentity: () => ({ data: { id: mocks.ownerId } }),
  useRecipe: () => ({ data: mocks.completedRecipe }),
  useToggleRecipeSharing: () => ({ mutate: mocks.makePrivate, isPending: false }),
  useSaveCapturedRecipe: () => ({ mutateAsync: mocks.save }),
  useCheckDuplicate: () => ({ mutateAsync: mocks.checkDuplicate }),
  useExtractionJobs: () => ({ data: mocks.jobs }),
  useLocations: () => ({ data: { locations: [
    { code: 'Guam', name: 'Guam' },
    { code: 'Hawaii', name: 'Hawaii' },
  ] } }),
}));
vi.mock('@/contexts/ExtractionContext', () => ({
  useAsyncExtraction: () => mocks.extraction,
}));
vi.mock('@/lib/api', () => ({
  api: {
    extractRecipeFromImage: vi.fn(),
    extractRecipeFromMultipleImages: mocks.extractMultiple,
    getPublishingDisclosure: mocks.disclosure,
  },
}));
vi.mock('@/lib/shareCapture', () => ({ consumePendingShareCapture: () => mocks.pendingCapture, stagePendingShareCapture: (capture: any) => { mocks.pendingCapture = capture; return 'token'; } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async () => mocks.inboxStorage,
  setItem: async (_key: string, value: string) => { mocks.inboxStorage = value; },
} }));
vi.mock('@/hooks/useImportInbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useImportInbox')>();
  return { ...actual, useImportInbox: () => mocks.realInbox ? actual.useImportInbox()
    : { ownerId: mocks.ownerId, entries: mocks.inboxEntries, storageError: null, hydrated: mocks.inboxHydrated } };
});
vi.mock('@/lib/importInbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/importInbox')>();
  return { ...actual, importInbox: new Proxy(actual.importInbox, {
    get(target, property: keyof typeof actual.importInbox) {
      if (mocks.realInbox) return target[property];
      return ({ hydrate: async () => undefined, snapshot: () => mocks.inboxEntries, add: mocks.addInbox,
        claim: mocks.claimInbox, patch: vi.fn(), remove: vi.fn(), removeWaiting: mocks.removeWaiting } as any)[property];
    },
  }) };
});
vi.mock('@/hooks/usePublishingDisclosure', () => ({
  usePublishingDisclosure: () => ({
    requestPublishing: mocks.requestPublishing, didChoosePrivate: () => true,
    isCheckingDisclosure: false,
  }),
}));
vi.mock('@/lib/imageImportClassification', async () => (
  await import('../lib/imageImportClassification')
));

import { legacyShareReceipts } from '@/lib/legacyShareReceipts';
import ExtractScreen from '../app/index';
import { importInbox } from '@/lib/importInbox';
import { useImportInboxProcessor } from '@/hooks/useImportInbox';
function InboxProcessor() { useImportInboxProcessor(); return null; }

/** Find a screen action by its visible themed-text label. */
function touchableWithText(renderer: ReactTestRenderer, text: string) {
  return renderer.root.findAllByType(
    'TouchableOpacity' as unknown as React.ComponentType,
  ).find(node => node.findAllByType(
    'ThemedText' as unknown as React.ComponentType,
  ).some(label => label.props.children === text));
}

describe('classified image recovery', () => {
  beforeEach(() => {
    mocks.realInbox = false;
    mocks.draftsReady = true; mocks.scanAvailable = null; mocks.manualAvailable = null; mocks.platform = 'ios';
    mocks.preferences.ready = true; mocks.preferences.isPublic = true; mocks.preferences.location = 'Guam'; mocks.pendingCapture = null; mocks.params.entry = undefined; mocks.params.captureToken = undefined; mocks.params.inboxCaptureId = undefined; mocks.params.show = undefined; mocks.inboxEntries = []; mocks.inboxHydrated = true;
    mocks.focused = true; mocks.ownerId = 'owner-a'; mocks.signedIn = true; mocks.authLoaded = true;
    legacyShareReceipts.clearRoute();
    mocks.uuid.mockReset(); mocks.uuid.mockReturnValue('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    mocks.params.sharedUrl = undefined; mocks.params.sharedReceiptId = undefined; mocks.setParams.mockReset();
    mocks.addInbox.mockReset(); mocks.addInbox.mockResolvedValue(undefined); mocks.claimInbox.mockClear();
    mocks.pendingShareCount = 0;
    mocks.queueChanged = null;
    mocks.getShareIntent.mockReset();
    mocks.save.mockReset();
    mocks.save.mockResolvedValue({ id: 'captured-recipe' });
    mocks.alert.mockClear();
    mocks.checkDuplicate.mockReset();
    mocks.checkDuplicate.mockResolvedValue({ exists: false });
    mocks.extractMultiple.mockClear();
    mocks.launchLibrary.mockClear();
    mocks.push.mockClear();
    mocks.clipboard.mockReset();
    mocks.clipboard.mockResolvedValue('https://example.com/copied');
    mocks.requestPublishing.mockReset();
    mocks.makePrivate.mockReset(); mocks.completedRecipe = undefined;
    mocks.disclosure.mockReset(); mocks.disclosure.mockResolvedValue({ requires_acceptance: true });
    mocks.requestPublishing.mockResolvedValue(true);
    mocks.jobs = []; mocks.removeWaiting.mockClear();
    mocks.extraction.jobId = null; mocks.extraction.requestKey = null; mocks.extraction.canRetryStart = false; mocks.extraction.canSaveDraft = false;
    mocks.extraction.cancel.mockReset(); mocks.extraction.cancel.mockResolvedValue(undefined);
    mocks.extraction.isComplete = false;
    mocks.extraction.isExtracting = false;
    mocks.extraction.isFailed = false;
    mocks.extraction.isPreparing = false;
    mocks.extraction.error = null;
    mocks.extraction.currentStep = '';
    mocks.extraction.jobKind = 'extract';
    mocks.extraction.recipeId = null;
    mocks.extraction.requestedIsPublic = false;
    mocks.extraction.sourceLocation = null;
    mocks.extraction.sourceNotes = '';
    mocks.extraction.sourceUrl = '';
    mocks.extraction.reset.mockReset();
    mocks.extraction.reset.mockResolvedValue(undefined);
    mocks.extraction.startExtraction.mockReset();
    mocks.extraction.startExtraction.mockResolvedValue({ isExisting: false });
  });

  it.each([true, false])('Finish → public approval %s starts exactly one import with that visibility', async (approved) => {
    mocks.realInbox = true;
    await importInbox.hydrate();
    for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
    await importInbox.add({ id: 'public-url', ownerId: 'owner-a', createdAt: 1, state: 'waiting',
      capture: { kind: 'url', url: 'https://example.com/public' },
      request: { url: 'https://example.com/public', is_public: true } });
    mocks.requestPublishing.mockResolvedValue(approved);
    mocks.extraction.startExtraction.mockResolvedValue({ jobId: 'job-public' });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<><ExtractScreen /><InboxProcessor /></>); });
    expect(mocks.extraction.startExtraction).not.toHaveBeenCalled();
    await act(async () => touchableWithText(renderer, 'Finish')!.props.onPress());
    await act(async () => renderer.update(<><ExtractScreen /><InboxProcessor /></>));
    expect(mocks.requestPublishing).toHaveBeenCalledExactlyOnceWith(undefined, { agreementOnly: true });
    expect(mocks.extraction.startExtraction).toHaveBeenCalledExactlyOnceWith(
      { url: 'https://example.com/public', is_public: approved }, 'share:public-url');
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'accepted', jobId: 'job-public' });
    expect(importInbox.snapshot()[0].publicConfirmed).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it('starts a public share without any prompt once the agreement is accepted', async () => {
    mocks.realInbox = true;
    mocks.disclosure.mockResolvedValue({ requires_acceptance: false });
    await importInbox.hydrate();
    for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
    await importInbox.add({ id: 'card-public', ownerId: 'owner-a', createdAt: 1, state: 'ready',
      capture: { kind: 'url', url: 'https://example.com/card' },
      request: { url: 'https://example.com/card', is_public: true } });
    mocks.params.inboxCaptureId = 'card-public';
    mocks.extraction.startExtraction.mockResolvedValue({ jobId: 'job-card' });
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<><ExtractScreen /><InboxProcessor /></>); });
      await act(async () => renderer.update(<><ExtractScreen /><InboxProcessor /></>));
      expect(mocks.extraction.startExtraction).toHaveBeenCalledExactlyOnceWith(
        { url: 'https://example.com/card', is_public: true }, 'share:card-public');
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('asks for the one publishing agreement when Open Håfa names a waiting public share', async () => {
    mocks.realInbox = true;
    await importInbox.hydrate();
    for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
    await importInbox.add({ id: 'card-public', ownerId: 'owner-a', createdAt: 1, state: 'ready',
      capture: { kind: 'url', url: 'https://example.com/card' },
      request: { url: 'https://example.com/card', is_public: true } });
    mocks.params.inboxCaptureId = 'card-public';
    mocks.extraction.startExtraction.mockResolvedValue({ jobId: 'job-card' });
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<><ExtractScreen /><InboxProcessor /></>); });
      await act(async () => renderer.update(<><ExtractScreen /><InboxProcessor /></>));
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
      expect(mocks.setParams).toHaveBeenCalledWith({ inboxCaptureId: undefined });
      await act(async () => renderer.update(<><ExtractScreen /><InboxProcessor /></>));
      expect(mocks.extraction.startExtraction).toHaveBeenCalledExactlyOnceWith(
        { url: 'https://example.com/card', is_public: true }, 'share:card-public');
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  const cardEntry = (overrides: Record<string, unknown> = {}) => ({ id: 'card-public', ownerId: 'owner-a', createdAt: 1, state: 'waiting',
    capture: { kind: 'url', url: 'https://example.com/card' }, request: { url: 'https://example.com/card', is_public: true }, ...overrides });

  it('waits for focus and saved imports before asking for the confirmation', async () => {
    mocks.inboxEntries = [cardEntry()];
    mocks.focused = false; mocks.inboxHydrated = false;
    mocks.params.inboxCaptureId = 'card-public';
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      mocks.focused = true;
      await act(async () => renderer.update(<ExtractScreen />));
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.setParams).not.toHaveBeenCalledWith({ inboxCaptureId: undefined });
      mocks.inboxHydrated = true;
      await act(async () => renderer.update(<ExtractScreen />));
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
      expect(mocks.setParams).toHaveBeenCalledWith({ inboxCaptureId: undefined });
      await act(async () => renderer.update(<ExtractScreen />));
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each([
    ['a private share', { request: { url: 'https://example.com/card', is_public: false } }, {}],
    ['an already confirmed share', { publicConfirmed: true }, {}],
    ['a share claimed for submission', { submissionClaimed: true }, {}],
    ['another account\'s share', { ownerId: 'owner-b' }, {}],
    ['a share waiting behind a running import', { state: 'ready' }, { isExtracting: true }],
    ['a parked share while another import runs', {}, { isExtracting: true }],
    ['a share while an uncertain start needs Reconnect', {}, { canRetryStart: true }],
  ])('only clears the route for %s', async (_name, overrides, extraction) => {
    mocks.inboxEntries = [cardEntry(overrides)];
    Object.assign(mocks.extraction, extraction);
    mocks.params.inboxCaptureId = 'card-public';
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.setParams).toHaveBeenCalledWith({ inboxCaptureId: undefined });
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.claimInbox).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps the route while the inbox processor has not parked the share yet', async () => {
    mocks.inboxEntries = [cardEntry({ state: 'ready' })];
    mocks.params.inboxCaptureId = 'card-public';
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.setParams).not.toHaveBeenCalledWith({ inboxCaptureId: undefined });
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });

  const hintFor = (renderer: ReactTestRenderer, text: string) => renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType)
    .find(node => node.props.children === text);

  // What the page reads from top to bottom, by its headings.
  const order = (renderer: ReactTestRenderer) => {
    const page = JSON.stringify(renderer.toJSON());
    return ['Unfinished imports', 'Recipe link"]', 'Other ways to add', '"Imports"'].map(words => [words.replace(/[^a-z ]/gi, ''), page.indexOf(words)] as const)
      .filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1]).map(([words]) => words);
  };

  it('puts the waiting import first when opened from the Library, and last when opened to add a recipe', async () => {
    mocks.inboxEntries = [cardEntry()];
    for (const [show, expected] of [['imports', ['Unfinished imports', 'Recipe link', 'Other ways to add']], [undefined, ['Recipe link', 'Other ways to add', 'Imports']]] as const) {
      mocks.params.show = show;
      let renderer!: ReactTestRenderer;
      try {
        await act(async () => { renderer = create(<ExtractScreen />); });
        expect(order(renderer)).toEqual(expected);
        expect(renderer.root.findAll(node => node.type === 'TouchableOpacity' as any && node.props.accessibilityLabel === 'Remove waiting import')).toHaveLength(1);
      } finally { await act(async () => renderer?.unmount()); }
    }
  });

  it('keeps finished imports, and anything started after opening, below the ways to add a recipe', async () => {
    const job = { created_at: '2026-08-01T00:00:00Z', job_kind: 'extract', progress: 40, url: 'https://example.com/a' };
    mocks.params.show = 'imports';
    mocks.jobs = [{ ...job, id: 'saved', status: 'completed', recipe_id: 'r1' }];
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(order(renderer)).toEqual(['Recipe link', 'Other ways to add', 'Imports']);
      mocks.inboxEntries = [cardEntry({ createdAt: Date.now() + 60_000 })];
      await act(async () => renderer.update(<ExtractScreen />));
      expect(order(renderer)).toEqual(['Recipe link', 'Other ways to add', 'Imports']);
      mocks.jobs = [...mocks.jobs, { ...job, id: 'stopped', status: 'failed', recipe_id: null }];
      await act(async () => renderer.update(<ExtractScreen />));
      expect(order(renderer)).toEqual(['Unfinished imports', 'Recipe link', 'Other ways to add', 'Imports']);
    } finally { await act(async () => renderer?.unmount()); }
  });

  it('does not lift a failed import above the link once its card under the button goes', async () => {
    mocks.params.show = 'imports';
    // A server clock ahead of the phone's must not matter.
    const failed = (id: string) => ({ id, created_at: '2999-08-01T00:00:00Z', job_kind: 'extract', progress: 40, url: 'https://example.com/a', status: 'failed', recipe_id: null });
    mocks.jobs = [failed('current')];
    mocks.extraction.jobId = 'current';
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(order(renderer)).toEqual(['Recipe link', 'Other ways to add']);
      mocks.extraction.jobId = null;
      await act(async () => renderer.update(<ExtractScreen />));
      expect(order(renderer)).toEqual(['Recipe link', 'Other ways to add', 'Imports']);
      mocks.jobs = [failed('current'), failed('other')];
      await act(async () => renderer.update(<ExtractScreen />));
      expect(order(renderer)).toEqual(['Unfinished imports', 'Recipe link', 'Other ways to add', 'Imports']);
    } finally { mocks.extraction.jobId = null; await act(async () => renderer?.unmount()); }
  });

  it('labels a share waiting on its publishing confirmation as waiting, not as a failure', async () => {
    mocks.inboxEntries = [cardEntry({ error: 'Review public sharing to finish this import.' })];
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      const hint = hintFor(renderer, 'Waiting · Tap Finish to agree to publishing');
      expect(hint).toBeDefined();
      expect(hint!.props.style).toContainEqual({ color: '#666' });
      expect(touchableWithText(renderer, 'Finish')).toBeDefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps the sign-in label for a signed-out public share', async () => {
    mocks.signedIn = false; mocks.ownerId = null;
    mocks.inboxEntries = [cardEntry({ ownerId: null })];
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(hintFor(renderer, 'Sign in to finish importing')).toBeDefined();
      expect(hintFor(renderer, 'Waiting · Tap Finish to agree to publishing')).toBeUndefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each([true, false])('carries one composer confirmation into one import (public=%s)', async approved => {
    mocks.realInbox = true;
    await importInbox.hydrate();
    for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
    mocks.requestPublishing.mockResolvedValueOnce(approved);
    mocks.extraction.startExtraction.mockResolvedValue({ jobId: 'composer-job' });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<><ExtractScreen /><InboxProcessor /></>); });
    try {
      await act(async () => renderer.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/composer'));
      await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe')!.props.onPress());
      expect(mocks.requestPublishing).toHaveBeenCalledOnce();
      expect(mocks.extraction.startExtraction).toHaveBeenCalledExactlyOnceWith(
        { url: 'https://example.com/composer', location: 'Guam', notes: '', is_public: approved },
        'share:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
      expect(importInbox.snapshot()[0]).toMatchObject({ ownerId: 'owner-a', state: 'accepted', jobId: 'composer-job' });
      expect(importInbox.snapshot()[0].publicConfirmed).toBeUndefined();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('follows a Settings change to Private while Import stays open, but keeps a pick for this draft', async () => {
    mocks.realInbox = true;
    await importInbox.hydrate();
    for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
    mocks.extraction.startExtraction.mockResolvedValue({ jobId: 'settings-job' });
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<><ExtractScreen /><InboxProcessor /></>); });
    try {
      mocks.preferences.isPublic = false;
      await act(async () => renderer.update(<><ExtractScreen /><InboxProcessor /></>));
      await act(async () => renderer.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/private'));
      await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe')!.props.onPress());
      expect(mocks.requestPublishing).not.toHaveBeenCalled();
      expect(mocks.extraction.startExtraction).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ url: 'https://example.com/private', is_public: false }), expect.any(String));
    } finally { await act(async () => renderer.unmount()); }
  });

  it('does not carry composer approval to a changed request', async () => {
    let approve!: (value: boolean) => void;
    mocks.requestPublishing.mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve; }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    try {
      const input = () => renderer.root.findByProps({ placeholder: 'Paste a recipe link' });
      await act(async () => input().props.onChangeText('https://example.com/a'));
      let submit!: Promise<void>;
      await act(async () => { submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe')!.props.onPress(); });
      await act(async () => input().props.onChangeText('https://example.com/b'));
      await act(async () => { approve(true); await submit; });
      expect(mocks.addInbox).not.toHaveBeenCalled();
      expect(input().props.value).toBe('https://example.com/b');
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each(['failed', 'expired', 'processing'] as const)('confirms cancellation for selected %s imports and retains the composer', async (status) => {
    mocks.extraction.jobId = 'selected-attempt';
    mocks.extraction.isFailed = status !== 'processing';
    mocks.extraction.isExtracting = status === 'processing';
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/next'));
    const label = status === 'processing' ? 'Cancel import' : 'Remove unfinished import';
    await act(async () => touchableWithText(renderer, label)!.props.onPress());
    expect(mocks.extraction.cancel).not.toHaveBeenCalled();
    const confirm = mocks.alert.mock.calls.at(-1)![2].find((action: { text: string }) => action.text === label);
    await act(async () => confirm.onPress());
    expect(mocks.extraction.cancel).toHaveBeenCalledExactlyOnceWith('selected-attempt');
    expect(renderer.root.findByProps({ placeholder: 'Paste a recipe link' }).props.value).toBe('https://example.com/next');
    await act(async () => renderer.unmount());
  });

  it('keeps an offline failed attempt retryable after confirming removal', async () => {
    mocks.extraction.jobId = 'failed'; mocks.extraction.isFailed = true;
    mocks.extraction.cancel.mockRejectedValueOnce(new Error('Offline'));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer, 'Remove unfinished import')!.props.onPress());
    const confirm = mocks.alert.mock.calls.at(-1)![2].find((action: { text: string }) => action.text === 'Remove unfinished import');
    await act(async () => confirm.onPress());
    expect(mocks.extraction.reset).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t remove import', 'Offline');
    expect(touchableWithText(renderer, 'Remove unfinished import')).toBeTruthy();
    await act(async () => renderer.unmount());
  });

  it('requires Reconnect for an uncertain receipt and protects saved source drafts', async () => {
    mocks.extraction.isFailed = true; mocks.extraction.canRetryStart = true; mocks.extraction.requestKey = 'share:uncertain';
    mocks.inboxEntries = [{ id: 'uncertain', ownerId: 'owner-a', state: 'error', capture: { kind: 'url', url: 'https://example.com/a' } }];
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(touchableWithText(renderer, 'Remove unfinished import')).toBeUndefined();
    expect(renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType).some(node => node.props.accessibilityLabel === 'Remove waiting import')).toBe(false);
    await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Reconnect')!.props.onPress());
    expect(mocks.extraction.retryPendingStart).toHaveBeenCalled();
    expect(mocks.extraction.cancel).not.toHaveBeenCalled(); expect(mocks.extraction.reset).not.toHaveBeenCalled();
    mocks.extraction.canRetryStart = false; mocks.extraction.jobId = 'draft-job'; mocks.extraction.recipeId = 'saved-draft';
    await act(async () => renderer.update(<ExtractScreen />));
    expect(touchableWithText(renderer, 'Remove unfinished import')).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it('continues a link import privately from the disclosure without a second tap', async () => {
    mocks.requestPublishing.mockResolvedValueOnce(false);
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer.root.findAllByType('Input' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Recipe link')!.props.onChangeText('https://example.com/recipe'));
    await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Import recipe')!.props.onPress());
    expect(mocks.addInbox).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ is_public: false }) }));
    await act(async () => renderer.unmount());
  });

  it('keeps settings separate from help, keeps privacy only on Import, and retains notes after closing', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const touchable = (label: string) => renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === label)!;
    const settings = () => renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => String(node.props.accessibilityLabel).startsWith('Cost estimates: '))!;
    expect(renderer.root.findAllByType('Modal' as unknown as React.ComponentType)).toHaveLength(0);
    await act(async () => settings().props.onPress());
    const modal = renderer.root.findAllByType('Modal' as unknown as React.ComponentType)[0];
    // Privacy choice lives once on Import, not repeated inside Import settings.
    expect(modal.findAll(node => node.props.accessibilityLabel === 'Private')).toHaveLength(0);
    await act(async () => touchable('Cost estimate location, Guam').props.onPress());
    await act(async () => touchable('Hawaii').props.onPress());
    expect(touchable('Cost estimate location, Hawaii').props.accessibilityState.expanded).toBe(false);
    await act(async () => renderer.root.findAllByType('Input' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Personal notes')!.props.onChangeText('Less sugar'));
    await act(async () => touchable('Done with import settings').props.onPress());
    expect(renderer.root.findAllByType('Modal' as unknown as React.ComponentType)).toHaveLength(0);
    // Spoken as it's written, so Voice Control can press it by its words.
    expect(settings().props.accessibilityLabel).toBe('Cost estimates: Hawaii. Notes added');
    await act(async () => settings().props.onPress());
    expect(renderer.root.findAllByType('Input' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Personal notes')!.props.value).toBe('Less sugar');
    await act(async () => renderer.unmount());
  });

  it('shows a signed-in owner’s saved Write your own draft on Import and opens it', async () => {
    mocks.manualAvailable = { title: 'Red Rice' };
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const row = touchableWithText(renderer, 'Continue: Red Rice');
    expect(row).toBeDefined();
    await act(async () => row!.props.onPress());
    expect(mocks.push).toHaveBeenCalledWith({ pathname: '/add-recipe', params: { isPublic: 'true' } });

    mocks.manualAvailable = { title: '   ' };
    await act(async () => renderer.update(<ExtractScreen />));
    expect(touchableWithText(renderer, 'Continue your recipe')).toBeDefined();

    mocks.signedIn = false; mocks.ownerId = null;
    await act(async () => renderer.update(<ExtractScreen />));
    expect(touchableWithText(renderer, 'Continue your recipe')).toBeUndefined();
    await act(async () => renderer.unmount());
  });

  it('places a failed import directly under the link composer above Other ways to add, and caps screenshots row text scale', async () => {
    mocks.extraction.isFailed = true;
    mocks.extraction.jobId = 'failed-1';
    mocks.extraction.sourceUrl = 'https://example.com/broken';
    mocks.extraction.error = 'We couldn’t read this link.';
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const texts = renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType).map(node => [node.props.children].flat().join(''));
    const failedIndex = texts.findIndex(text => text.includes('We couldn’t read this link.'));
    const otherWaysIndex = texts.indexOf('Other ways to add');
    expect(failedIndex).toBeGreaterThan(-1);
    expect(otherWaysIndex).toBeGreaterThan(-1);
    expect(failedIndex).toBeLessThan(otherWaysIndex);

    const scanTitle = renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Scan photos or screenshots')!;
    expect(scanTitle.props.maxFontSizeMultiplier).toBeLessThanOrEqual(2.2);
    await act(async () => renderer.unmount());
  });

  it.each(['edit', 'account', 'unmount'] as const)('does not overwrite a newer draft after a clipboard %s race', async (change) => {
    let finish!: (text: string) => void;
    mocks.clipboard.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Paste recipe link')!.props.onPress());
    const input = () => renderer.root.findAllByType('Input' as unknown as React.ComponentType)
      .find(node => node.props.accessibilityLabel === 'Recipe link')!;
    if (change === 'edit') await act(async () => input().props.onChangeText('https://example.com/newer'));
    if (change === 'account') { mocks.ownerId = 'owner-b'; await act(async () => renderer.update(<ExtractScreen />)); }
    if (change === 'unmount') await act(async () => renderer.unmount());
    await act(async () => finish('https://example.com/stale'));
    if (change !== 'unmount') {
      expect(input().props.value).toBe(change === 'edit' ? 'https://example.com/newer' : '');
      await act(async () => renderer.unmount());
    }
  });

  it('preserves a retained URL receipt through delayed A unmount and B remount, then allows a later identical share', async () => {
    mocks.params.sharedUrl = 'https://example.com/shared';
    mocks.uuid.mockReturnValueOnce('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa').mockReturnValueOnce('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    mocks.setParams.mockImplementation((patch: Partial<typeof mocks.params>) => { Object.assign(mocks.params, patch); });
    let finish!: () => void;
    mocks.addInbox.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer.unmount());
    mocks.ownerId = 'owner-b';
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(mocks.addInbox).toHaveBeenCalledOnce();
    expect(mocks.params.sharedReceiptId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(mocks.setParams.mock.invocationCallOrder[0]).toBeLessThan(mocks.addInbox.mock.invocationCallOrder[0]);
    expect(mocks.addInbox.mock.calls[0][0]).toMatchObject({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ownerId: 'owner-a' });
    await act(async () => finish());
    expect(mocks.params).toMatchObject({ sharedUrl: undefined, sharedReceiptId: undefined });
    await act(async () => renderer.update(<ExtractScreen />));
    mocks.params.sharedUrl = 'https://example.com/shared';
    await act(async () => renderer.update(<ExtractScreen />));
    expect(mocks.addInbox).toHaveBeenCalledTimes(2);
    expect(mocks.addInbox.mock.calls[1][0]).toMatchObject({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ownerId: 'owner-b', state: 'ready' });
    await act(async () => renderer.unmount());
  });

  it('persists one legacy URL receipt while a delayed write spans an account transition', async () => {
    mocks.params.sharedUrl = 'https://example.com/shared';
    let finish!: () => void;
    mocks.addInbox.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<ExtractScreen />));
    expect(mocks.addInbox).toHaveBeenCalledOnce();
    await act(async () => finish());
    await act(async () => renderer.update(<ExtractScreen />));
    expect(mocks.addInbox).toHaveBeenCalledOnce();
    expect(mocks.addInbox.mock.calls[0][0]).toMatchObject({ ownerId: 'owner-a', state: 'ready', capture: { url: 'https://example.com/shared' } });
    expect(mocks.setParams).toHaveBeenCalledWith({ sharedUrl: undefined, sharedReceiptId: undefined });
    await act(async () => renderer.unmount());
  });

  it.each(['signed-out', 'identity-pending'] as const)('stores %s legacy shares unassigned until an explicit claim', async (state) => {
    mocks.params.sharedUrl = 'https://example.com/shared'; mocks.ownerId = null;
    mocks.signedIn = state !== 'signed-out';
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(mocks.addInbox.mock.calls[0][0]).toMatchObject({ ownerId: null, state: 'waiting' });
    mocks.signedIn = true; mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<ExtractScreen />));
    expect(mocks.addInbox).toHaveBeenCalledOnce(); expect(mocks.claimInbox).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('retries the same failed receipt ID and owner instead of assigning the new account', async () => {
    mocks.params.sharedUrl = 'https://example.com/shared';
    mocks.addInbox.mockRejectedValueOnce(new Error('Disk unavailable'));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const original = mocks.addInbox.mock.calls[0][0];
    const retry = mocks.alert.mock.calls.find(([title]) => title === 'Couldn’t save import')?.[2].find((action: { text: string }) => action.text === 'Retry');
    await act(async () => retry.onPress());
    expect(mocks.addInbox.mock.calls[1][0]).toEqual(original);
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<ExtractScreen />));
    expect(mocks.addInbox).toHaveBeenCalledTimes(2);
    await act(async () => renderer.unmount());
  });

  it('locks Open next until native acknowledgement updates the queue count', async () => {
    vi.useFakeTimers();
    mocks.pendingShareCount = 2;
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      await act(async () => { vi.advanceTimersByTime(400); });
      const openNext = touchableWithText(renderer, 'Open next')!;

      await act(async () => {
        openNext.props.onPress();
        openNext.props.onPress();
      });
      expect(mocks.getShareIntent).toHaveBeenCalledExactlyOnceWith('');
      expect(touchableWithText(renderer, 'Open next')!.props.disabled).toBe(true);
      const waitingCopy = () => renderer.root.findAllByType(
        'ThemedText' as unknown as React.ComponentType,
      ).map(node => Array.isArray(node.props.children)
        ? node.props.children.join('')
        : node.props.children);
      expect(waitingCopy()).toContain('2 shared recipes waiting to sync');
      await act(async () => { vi.advanceTimersByTime(6_000); });
      expect(touchableWithText(renderer, 'Open next')!.props.disabled).toBe(true);

      await act(async () => { mocks.queueChanged?.({ pendingCount: 1 }); });
      expect(waitingCopy()).toContain('1 shared recipe waiting to sync');
      expect(touchableWithText(renderer, 'Open next')!.props.disabled).toBe(false);
    } finally {
      await act(async () => renderer?.unmount());
      vi.useRealTimers();
    }
  });

  it('does not save A images under B after a delayed extraction', async () => {
    let finish!: (value: any) => void;
    mocks.extractMultiple.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer, 'Scan photos or screenshots')!.props.onPress());
    const chooseAction = mocks.alert.mock.calls.at(-1)?.[2].find((action: { text: string }) => action.text === 'Choose screenshots or photos');
    await act(async () => { await chooseAction.onPress(); });
    let submit!: Promise<void>;
    await act(async () => { submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe from 2 images')!.props.onPress(); });
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<ExtractScreen />));
    await act(async () => { finish({ success: true, recipe: { title: 'A images', components: [] } }); await submit; });
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('opens a private photo draft while retaining every selected source image', async () => {
    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(<ExtractScreen />);
    });

    await act(async () => {
      touchableWithText(renderer!, 'Scan photos or screenshots')!.props.onPress();
    });
    const chooseAction = mocks.alert.mock.calls.at(-1)?.[2]
      .find((action: { text: string }) => action.text === 'Choose screenshots or photos');
    await act(async () => {
      await chooseAction.onPress();
    });

    const earlier = renderer!.root.findAll(node => node.props.accessibilityLabel === 'Move page 2 earlier')[0];
    await act(async () => earlier.props.onPress());
    const extractButton = renderer!.root.findAllByType(
      'Button' as unknown as React.ComponentType,
    ).find(node => node.props.children === 'Import recipe from 2 images')!;
    await act(async () => {
      await extractButton.props.onPress();
    });

    expect(mocks.extractMultiple).toHaveBeenCalledWith([
      expect.objectContaining({ uri: 'file:///recipe-back.jpg' }),
      expect.objectContaining({ uri: 'file:///recipe-front.jpg' }),
    ], 'Guam');
    const failure = mocks.alert.mock.calls.find(([title]) => title === 'Choose one recipe');
    const recoverAction = failure?.[2]
      .find((action: { text: string }) => action.text === 'Use image & enter manually');
    await act(async () => recoverAction.onPress());

    expect(mocks.push).toHaveBeenCalledWith({
      pathname: '/edit-capture',
      params: {
        initialData: JSON.stringify({ title: '', components: [{ name: 'Main', ingredients: [], steps: [] }] }),
        captureId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', captureOwnerId: 'owner-a',
        captureSource: 'photo', isPublic: 'false', originalPages: JSON.stringify([{ uri: 'file:///recipe-back.jpg' }, { uri: 'file:///recipe-front.jpg' }]),
      },
    });
    expect(renderer!.root.findAllByType(
      'Image' as unknown as React.ComponentType,
    ).map(node => node.props.source.uri)).toEqual([
      'file:///recipe-back.jpg',
      'file:///recipe-front.jpg',
    ]);
  });

  it.each([false, true])('keeps a completed import available without navigation, including uncertainty=%s', async (uncertain) => {
    mocks.extraction.isComplete = true;
    mocks.extraction.lowConfidence = uncertain;
    mocks.extraction.recipeId = 'completed-recipe';
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.extraction.reset).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByType('Button' as unknown as React.ComponentType).some(node => node.props.children === 'Open recipe')).toBe(true);
    await act(async () => renderer!.unmount());
  });

  it('keeps the next draft and waiting capture when the previous job completes', async () => {
    mocks.extraction.isExtracting = true;
    mocks.inboxEntries = [{ id: 'b', ownerId: 'owner-a', state: 'ready', capture: { kind: 'url', url: 'https://example.com/b' } }];
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/c'));
    mocks.extraction.isExtracting = false;
    mocks.extraction.isComplete = true;
    mocks.extraction.recipeId = 'recipe-a';
    await act(async () => renderer!.update(<ExtractScreen />));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.extraction.reset).not.toHaveBeenCalled();
    expect(renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.value).toBe('https://example.com/c');
    expect(mocks.inboxEntries[0].id).toBe('b');
    await act(async () => renderer!.unmount());
    mocks.inboxEntries = [];
  });

  it('offers one-tap Make private on a public saved import', async () => {
    mocks.extraction.isComplete = true;
    mocks.extraction.recipeId = 'public-recipe';
    mocks.completedRecipe = { is_public: true };
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer!, 'Make private')!.props.onPress());
    expect(mocks.makePrivate).toHaveBeenCalledExactlyOnceWith({ id: 'public-recipe', isPublic: false }, expect.any(Object));
    await act(async () => renderer!.unmount());
  });

  it('has no Make private on a saved import that is already private', async () => {
    mocks.extraction.isComplete = true;
    mocks.extraction.recipeId = 'private-recipe';
    mocks.completedRecipe = { is_public: false };
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(touchableWithText(renderer!, 'Make private')).toBeUndefined();
    await act(async () => renderer!.unmount());
  });

  it('opens a completed recipe only after an explicit action and preserves the next draft', async () => {
    mocks.extraction.isComplete = true;
    mocks.extraction.recipeId = 'saved-recipe';
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/next'));
    expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => renderer!.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Open recipe')!.props.onPress());
    expect(mocks.push).toHaveBeenCalledWith('/recipe/saved-recipe');
    expect(renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.value).toBe('https://example.com/next');
    await act(async () => renderer!.unmount());
  });

  it('does not redirect a recipe re-extraction from the import screen', async () => {
    mocks.extraction.isComplete = true;
    mocks.extraction.jobKind = 'reextract';
    mocks.extraction.recipeId = 're-extracted-recipe';
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => renderer!.unmount());
  });

  it('queues another link while the current extraction is running', async () => {
    mocks.extraction.isExtracting = true;
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/b'));
    await act(async () => renderer!.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import another')!.props.onPress());
    expect(mocks.addInbox).toHaveBeenCalledWith(expect.objectContaining({ state: 'ready', capture: { kind: 'url', url: 'https://example.com/b' } }));
    expect(mocks.extraction.reset).not.toHaveBeenCalled();
    expect(mocks.extraction.startExtraction).not.toHaveBeenCalled();
    await act(async () => renderer!.unmount());
  });

  it.each(['duplicate', 'storage'] as const)('retains B while private intake A awaits %s', async (boundary) => {
    mocks.preferences.isPublic = false;
    let finish!: () => void;
    if (boundary === 'duplicate') mocks.checkDuplicate.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ exists: false }); }));
    else mocks.addInbox.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const input = () => renderer.root.findByProps({ placeholder: 'Paste a recipe link' });
    await act(async () => input().props.onChangeText('https://example.com/a'));
    let submit!: Promise<void>;
    await act(async () => { submit = renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe')!.props.onPress(); });
    await act(async () => input().props.onChangeText('https://example.com/b'));
    await act(async () => { finish(); await submit; });
    expect(mocks.addInbox).toHaveBeenCalledWith(expect.objectContaining({ capture: { kind: 'url', url: 'https://example.com/a' } }));
    expect(input().props.value).toBe('https://example.com/b');
    await act(async () => renderer.unmount());
  });
  it('keeps new imports disabled until durable recovery finishes', async () => {
    mocks.extraction.isPreparing = true;

    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(<ExtractScreen />);
    });

    const preparingButton = renderer!.root.findAllByType(
      'Button' as unknown as React.ComponentType,
    ).find(node => node.props.children === 'Preparing imports...')!;
    expect(preparingButton.props.disabled).toBe(true);
  });

  it('retries the original failed import without overwriting the next draft', async () => {
    mocks.extraction.isFailed = true;
    mocks.extraction.error = 'Could not read the page';
    mocks.extraction.sourceUrl = 'https://example.com/recipe';
    mocks.extraction.sourceLocation = 'Hawaii';
    mocks.extraction.sourceNotes = 'Use the caption measurements';
    mocks.extraction.requestedIsPublic = true;
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.onChangeText('https://example.com/next'));
    await act(async () => renderer!.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Retry import')!.props.onPress());
    expect(mocks.addInbox).toHaveBeenCalledWith(expect.objectContaining({ request: { url: 'https://example.com/recipe', location: 'Hawaii', notes: 'Use the caption measurements', is_public: true } }));
    expect(renderer!.root.findByProps({ placeholder: 'Paste a recipe link' }).props.value).toBe('https://example.com/next');
    await act(async () => renderer!.unmount());
  });

  it('keeps a private captured image private when account defaults hydrate late, then restores composer defaults', async () => {
    mocks.preferences.ready = false;
    mocks.inboxEntries = [{ id: 'private-image', ownerId: 'owner-a', state: 'waiting',
      capture: { kind: 'images', images: [{ uri: 'file:///private.jpg', mimeType: 'image/jpeg' }, { uri: 'file:///private-back.jpg', mimeType: 'image/jpeg' }] },
      preferences: { isPublic: false, location: 'Hawaii' } }];
    mocks.setParams.mockImplementation((patch) => Object.assign(mocks.params, patch));
    mocks.extractMultiple.mockResolvedValueOnce({ success: true, recipe: { title: 'Private family recipe', components: [] } } as any);
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer, 'Finish')!.props.onPress());
    await act(async () => renderer.update(<ExtractScreen />));
    const pageNumber = renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType).find(node => node.props.children === 1)!;
    expect(Object.assign({}, ...[pageNumber.props.style].flat(Infinity)).color).toBe('#00261F');
    mocks.draftsReady = true; mocks.scanAvailable = null; mocks.manualAvailable = null; mocks.platform = 'ios';
    mocks.preferences.ready = true;
    await act(async () => renderer.update(<ExtractScreen />));
    await act(async () => renderer.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Import recipe from 2 images')!.props.onPress());
    expect(mocks.requestPublishing).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ is_public: false, capture_id: 'private-image' }));
    expect(mocks.extractMultiple.mock.calls.at(-1)?.[1]).toBe('Hawaii');
    expect(renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType)
      .some(node => node.props.children === 'Public in Discover')).toBe(true);
    await act(async () => renderer.unmount());
  });

  it('applies private account defaults that arrive after a captured photo is closed', async () => {
    mocks.preferences.ready = false;
    mocks.inboxEntries = [{ id: 'photo', ownerId: 'owner-a', state: 'waiting',
      capture: { kind: 'images', images: [{ uri: 'file:///photo.jpg', mimeType: 'image/jpeg' }] },
      preferences: { isPublic: true, location: 'Hawaii' } }];
    mocks.setParams.mockImplementation((patch) => Object.assign(mocks.params, patch));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer, 'Finish')!.props.onPress());
    await act(async () => renderer.update(<ExtractScreen />));
    // The gallery back action is the first touchable in its header.
    const headerActions = renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType);
    await act(async () => headerActions[0].props.onPress());
    await act(async () => mocks.alert.mock.calls.at(-1)![2].find((action: { text: string }) => action.text === 'Delete draft').onPress());
    mocks.draftsReady = true; mocks.scanAvailable = null; mocks.manualAvailable = null; mocks.platform = 'ios';
    mocks.preferences.ready = true; mocks.preferences.isPublic = false;
    await act(async () => renderer.update(<ExtractScreen />));
    expect(renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType)
      .some(node => node.props.accessibilityLabel === 'Private' && node.props.accessibilityState?.checked)).toBe(true);
    await act(async () => renderer.unmount());
  });

  it('keeps extracted images recoverable after a failed automatic save', async () => {
    const recipe = { title: 'Red Rice', components: [] };
    mocks.extractMultiple.mockResolvedValueOnce({ success: true, recipe } as any);
    mocks.save.mockRejectedValueOnce(new Error('Offline'));
    let renderer: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => touchableWithText(renderer!, 'Scan photos or screenshots')!.props.onPress());
    const choose = mocks.alert.mock.calls.at(-1)?.[2].find((action: { text: string }) => action.text === 'Choose screenshots or photos');
    await act(async () => choose.onPress());
    await act(async () => renderer!.root.findAllByType('Button' as unknown as React.ComponentType)
      .find(node => node.props.children === 'Import recipe from 2 images')!.props.onPress());
    expect(mocks.extractMultiple).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith({ pathname: '/ocr-review', params: {
      recipe: JSON.stringify(recipe), sourceType: 'photo', isPublic: 'true', location: 'Guam', saveFailed: 'true',
      captureId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', captureOwnerId: 'owner-a', saveErrorKind: 'retry', saveErrorMessage: 'Offline',
      originalPages: JSON.stringify([{ uri: 'file:///recipe-front.jpg' }, { uri: 'file:///recipe-back.jpg' }]),
    } });
  });

it('clears a Keep private link after asynchronous inbox persistence', async () => {
  mocks.requestPublishing.mockResolvedValueOnce(false);
  let finishAdd!: () => void;
  mocks.addInbox.mockImplementationOnce(() => new Promise<undefined>(resolve => { finishAdd = () => resolve(undefined); }));
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<ExtractScreen />); });
  const link = () => renderer.root.findAllByType('Input' as unknown as React.ComponentType).find(node => node.props.accessibilityLabel === 'Recipe link')!;
  try {
    await act(async () => link().props.onChangeText('https://example.com/private-recipe'));
    await act(async () => { void renderer.root.findAllByType('Button' as unknown as React.ComponentType).find(node => node.props.children === 'Import recipe')!.props.onPress(); });
    expect(mocks.addInbox).toHaveBeenCalledOnce();
    await act(async () => finishAdd());
    expect(link().props.value).toBe('');
  } finally { await act(async () => renderer.unmount()); }
});
  it('does not copy a picker result that returns after account change', async () => {
    const { preserveDraftImage } = await import('@/lib/privateRecipeDrafts');
    vi.mocked(preserveDraftImage).mockClear();
    let finish!: (value: any) => void;
    mocks.launchLibrary.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    await act(async () => renderer.root.findAllByType('TouchableOpacity' as any).find(node => node.props.accessibilityLabel === 'Scan photos or screenshots')!.props.onPress());
    // The chooser's photo action opens the asynchronous OS picker.
    const choices = mocks.alert.mock.calls.at(-1)?.[2];
    let pending: Promise<void>;
    await act(async () => { pending = choices.find((button: any) => button.text === 'Choose screenshots or photos').onPress(); });
    mocks.ownerId = 'owner-b';
    await act(async () => renderer.update(<ExtractScreen />));
    await act(async () => { finish({ canceled: false, assets: [{ uri: 'file:///old-private.jpg' }] }); await pending; });
    expect(preserveDraftImage).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('keeps newer link edits when an earlier Keep private import finishes', async () => {
    mocks.requestPublishing.mockResolvedValueOnce(false);
    let finish!: () => void;
    mocks.addInbox.mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(<ExtractScreen />); });
    const link = () => renderer.root.findAllByType('Input' as any).find(node => node.props.accessibilityLabel === 'Recipe link')!;
    try {
      await act(async () => link().props.onChangeText('https://example.com/submitted'));
      await act(async () => { void renderer.root.findAllByType('Button' as any).find(node => node.props.children === 'Import recipe')!.props.onPress(); });
      await act(async () => link().props.onChangeText('https://example.com/next'));
      await act(async () => finish());
      expect(link().props.value).toBe('https://example.com/next');
    } finally { await act(async () => renderer.unmount()); }
  });

  it.each(['scan', 'photos'])('preserves the guest %s entry through sign-in', async entry => {
    mocks.signedIn = false; mocks.ownerId = null; mocks.params.entry = entry;
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      const signIn = renderer.root.findAllByType('Button' as any).find(node => node.props.children === 'Sign in to import')!;
      await act(async () => signIn.props.onPress());
      expect(mocks.push).toHaveBeenCalledWith({ pathname: '/(auth)/sign-in', params: { entry } });
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('puts the guest sign-in prompt at the top of the scrolling import content', async () => {
    mocks.signedIn = false; mocks.ownerId = null;
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      const banner = renderer.root.findAllByType('SignInBanner' as any);
      expect(banner).toHaveLength(1);
      expect(banner[0].props.message).toBe('Sign in to import recipes');
      const scroll = renderer.root.findAllByType('ScrollView' as any).find(node => node.findAllByType('SignInBanner' as any).length > 0);
      // Inside the scroll content, ahead of the link composer, rather than docked at the bottom of the screen.
      expect(scroll).toBeDefined();
      const order = scroll!.findAll((node: any) => node.type === 'SignInBanner' || node.props.placeholder === 'Paste a recipe link');
      expect(order[0].type).toBe('SignInBanner');
    } finally { await act(async () => renderer.unmount()); }
  });

  it('opens and cancels the photos entry without requiring broad photo access', async () => {
    const { preserveDraftImage } = await import('@/lib/privateRecipeDrafts');
    vi.mocked(preserveDraftImage).mockClear();
    mocks.params.entry = 'photos';
    mocks.launchLibrary.mockResolvedValueOnce({ canceled: true, assets: null } as any);
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.launchLibrary).toHaveBeenCalledOnce();
      expect(mocks.setParams).toHaveBeenCalledWith({ entry: undefined });
      expect(preserveDraftImage).not.toHaveBeenCalled();
      expect(mocks.alert.mock.calls.some(([title]) => title === 'Photo access is off')).toBe(false);
    } finally { await act(async () => renderer.unmount()); mocks.params.entry = undefined; }
  });

  it('waits for the account default before opening the scan entry', async () => {
    mocks.params.entry = 'photos'; mocks.preferences.ready = false;
    mocks.launchLibrary.mockResolvedValueOnce({ canceled: true, assets: null } as any);
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
      mocks.preferences.ready = true;
      await act(async () => renderer.update(<ExtractScreen />));
      expect(mocks.launchLibrary).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); mocks.params.entry = undefined; }
  });

  it('waits for draft loading and refuses to replace an unresolved scan', async () => {
    mocks.params.entry = 'photos'; mocks.draftsReady = false;
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
      mocks.draftsReady = true; mocks.scanAvailable = { selectedImages: ['private-old-page'] };
      await act(async () => renderer.update(<ExtractScreen />));
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
      expect(mocks.alert).toHaveBeenCalledWith('Finish or delete your previous scan', expect.any(String));
    } finally { await act(async () => renderer.unmount()); }
  });

  it('waits for a direct web action before opening the photo picker', async () => {
    mocks.platform = 'web'; mocks.params.entry = 'photos';
    mocks.launchLibrary.mockResolvedValueOnce({ canceled: true, assets: null } as any);
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
      const choose = renderer.root.findAll(node => node.props.title === 'Choose photos' && node.props.onPress)[0];
      await act(async () => choose.props.onPress());
      expect(mocks.launchLibrary).toHaveBeenCalledOnce();
    } finally { await act(async () => renderer.unmount()); }
  });

  it('ignores unsupported entry parameters instead of opening photos', async () => {
    mocks.params.entry = 'link';
    let renderer!: ReactTestRenderer;
    try {
      await act(async () => { renderer = create(<ExtractScreen />); });
      expect(mocks.launchLibrary).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); mocks.params.entry = undefined; }
  });

});

it('identifies the active import source before its details are expanded', async () => {
  mocks.extraction.isExtracting = true; mocks.extraction.sourceUrl = 'https://www.youtube.com/watch?v=active-video';
  let renderer!: ReactTestRenderer;
  try {
    await act(async () => { renderer = create(<ExtractScreen />); });
    const copy = renderer.root.findAllByType('ThemedText' as any).map(node => node.props.children).flat(Infinity).join(' ');
    expect(copy).toContain('YouTube'); expect(copy).toContain('watch · active-video');
  } finally { await act(async () => renderer.unmount()); mocks.extraction.isExtracting = false; mocks.extraction.sourceUrl = ''; }
});
