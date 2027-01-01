// @ts-ignore -- Node types are not part of the app tsconfig; this runs only under Vitest.
import Module from 'node:module';
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  fontScale: 1,
  cachedOwner: undefined as { id: string } | undefined,
  recipePreferences: { ready: true, isPublic: true },
  saveRecipeDefaults: vi.fn(async (_input: { visibility: 'public' | 'private' }) => ({ default_visibility: 'public', chosen: true })),
  alert: vi.fn(),
  getIdentity: vi.fn(),
  deleteAccount: vi.fn(),
  setThemePreference: vi.fn(),
  setTextSize: vi.fn(),
  refetchCount: vi.fn(),
  saveAnalyticsPreference: vi.fn().mockResolvedValue(undefined),
  countError: false,
  showDeveloperTools: true,
  // The sign-out and account-deletion cleanup, in the order it ran.
  forgetSignedIn: vi.fn(),
  markMigrationSignedOut: vi.fn(),
  clearVerifiedAccountOwner: vi.fn(),
  clearAccountOnboarding: vi.fn(),
  clearPendingPantry: vi.fn(),
  clearAccountChatStorage: vi.fn(),
  clearGroceryWidgetSession: vi.fn(),
  eraseDeletedAccountGroceryWidget: vi.fn(),
  cancelQueries: vi.fn(),
  clearAllOfflineGroceryData: vi.fn(),
  clearDrafts: vi.fn(),
  setTokenGetter: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('@/hooks/useKeyboardHeight', () => ({ useKeyboardHeight: () => 0 }));
vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return {
    useWindowDimensions: () => ({ width: 390, fontScale: mocks.fontScale }),
    ActivityIndicator: host('ActivityIndicator'),
    Alert: { alert: mocks.alert },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Linking: { openURL: vi.fn() },
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    Platform: { OS: 'ios' },
    ScrollView: host('ScrollView'),
    Share: { share: vi.fn() },
    Switch: host('Switch'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    TextInput: host('TextInput'),
    TouchableOpacity: host('TouchableOpacity'),
    View: host('NativeView'),
  };
});
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ clear: vi.fn(), cancelQueries: mocks.cancelQueries, getQueryData: () => mocks.cachedOwner }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@clerk/expo', () => ({
  useAuth: () => ({ isSignedIn: true, isLoaded: true, sessionId: 'sess-1' }),
  useClerk: () => ({ signOut: mocks.signOut }),
  useUser: () => ({ user: { firstName: 'Leon', lastName: 'S', update: vi.fn() } }),
}));
vi.mock('expo-router', () => ({ Stack: { Screen: (props: any) => React.createElement(React.Fragment, null, props.options?.headerLeft?.(), props.options?.headerRight?.(), props.options?.title ? React.createElement('Text', null, props.options.title) : null) },  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '3.0.0' } } }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return { TextInput: 'TextInput',
    TextScaleContext: ReactModule.createContext(1),
    Card: host('Card'),
    Divider: () => null,
    SectionHeader: ({ title }: { title: string }) => ReactModule.createElement('SectionHeader', null, title),
    Text: host('ThemedText'),
    View: host('ThemedView'),
    useColors: () => ({
      background: '#fff',
      backgroundSecondary: '#f7f2e8',
      border: '#ddd',
      card: '#fff',
      error: '#b42318',
      text: '#111',
      textMuted: '#666',
      textSecondary: '#555',
      tint: '#155c52',
      actionText: '#155c52',
    }),
  };
});
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('@/components/SettingsProfileCard', () => ({ SettingsProfileCard: () => null }));
vi.mock('@/hooks/useImportPreferences', () => ({ useImportPreferences: () => mocks.recipePreferences }));
vi.mock('@/hooks/useRecipeDefaults', () => ({ useRecipeDefaults: () => ({ save: mocks.saveRecipeDefaults, isSaving: false }) }));
vi.mock('@/hooks/useRecipes', () => ({
  useCurrentUserIdentity: () => ({ data: { id: 'owner-a' } }),
  useRecipeCount: () => ({
    data: mocks.countError ? undefined : { count: 7 },
    isError: mocks.countError,
    refetch: mocks.refetchCount,
  }),
  useSavedRecipes: () => ({ data: { pages: [] }, total: 3, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/lib/api', () => ({
  API_BASE_URL: 'https://api.example.test',
  get SHOW_DEVELOPER_TOOLS() {
    return mocks.showDeveloperTools;
  },
  api: { getCurrentUserIdentity: mocks.getIdentity, deleteAccount: mocks.deleteAccount, setTokenGetter: mocks.setTokenGetter },
}));
vi.mock('@/lib/sentry', () => ({ captureMessage: vi.fn(), captureError: vi.fn() }));
vi.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ themePreference: 'dark', setThemePreference: mocks.setThemePreference }),
}));
vi.mock('@/lib/offlineStorage', () => ({ clearAllOfflineGroceryData: mocks.clearAllOfflineGroceryData }));
vi.mock('@/lib/signInFallback', () => ({ forgetSignedIn: mocks.forgetSignedIn }));
vi.mock('@/lib/chatDrafts', () => ({ clearAccountChatStorage: mocks.clearAccountChatStorage }));
vi.mock('@/lib/clerkMigration', () => ({ CLERK_ENVIRONMENT: 'production', markMigrationSignedOut: mocks.markMigrationSignedOut }));
vi.mock('@/lib/groceryWidget', () => ({ clearGroceryWidgetSession: mocks.clearGroceryWidgetSession,
  eraseDeletedAccountGroceryWidget: mocks.eraseDeletedAccountGroceryWidget }));
vi.mock('@/lib/pantryWrites', () => ({ clearPendingPantry: mocks.clearPendingPantry }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { clearAll: mocks.clearDrafts } }));
vi.mock('@/lib/accountAccess', () => ({ hasDurableSignInMethod: () => true }));
vi.mock('@/lib/accountOnboarding', () => ({ clearAccountOnboarding: mocks.clearAccountOnboarding, clearVerifiedAccountOwner: mocks.clearVerifiedAccountOwner,
  endVerifiedAccountSession: mocks.clearVerifiedAccountOwner }));
vi.mock('@/hooks/useTimerSound', () => ({
  TIMER_SOUNDS: [
    { id: 'default', label: 'Default', description: 'Pleasant notification sound' },
    { id: 'bell', label: 'Bell', description: 'Simple bell ring' },
    { id: 'none', label: 'None', description: 'Vibration only (no sound)' },
  ],
  playTimerSoundPreview: vi.fn(),
  useTimerSoundPreference: () => ({ soundPreference: 'bell', setTimerSound: vi.fn() }),
}));
vi.mock('@/hooks/useTTS', () => ({
  TTS_VOICES: [
    { id: 'alloy', name: 'Alloy', description: 'Neutral, balanced' },
    { id: 'echo', name: 'Echo', description: 'Soft, gentle' },
  ],
  useTTSVoice: () => ({ voice: 'alloy', setVoice: vi.fn() }),
}));
vi.mock('@/hooks/useTextSize', () => ({
  TEXT_SIZE_LABELS: { small: 'Small', medium: 'Medium', large: 'Large', 'extra-large': 'Extra large' },
  useTextSize: () => ({ textSize: 'large', setTextSize: mocks.setTextSize, scale: 1.15 }),
}));
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32, underHeader: 16 }, fontFamily: { display: 'Fraunces_600SemiBold' },
  fontSize: { xs: 11, sm: 13, md: 15, lg: 18, xl: 20, xxl: 24, xxxl: 30 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { sm: 4, md: 14, lg: 20, xl: 28, full: 9999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/lib/usageAnalytics', () => ({
  loadUsageAnalyticsPreference: async () => true,
  setUsageAnalyticsPreference: mocks.saveAnalyticsPreference,
}));
vi.mock('@/lib/appVersion', () => ({ resolveAppVersion: (version?: string) => version ?? '0.0.0' }));
vi.mock('@/lib/settingsProfile', () => ({ resolveSettingsProfileName: () => 'Leon S' }));

import SettingsScreen from '../app/settings';

function textOf(node: ReactTestInstance | string | number): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node.children.map(textOf).join('');
}

function touchables(renderer: ReactTestRenderer) {
  return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType);
}

function byLabel(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAll(node => node.type === ('TouchableOpacity' as unknown) || node.type === ('Pressable' as unknown))
    .find((node) => node.props.accessibilityLabel === label);
}

async function renderSettings() {
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(<SettingsScreen />);
  });
  return renderer!;
}

// settings.tsx lazily `require`s '@/lib/api' inside the component, which
// bypasses vi.mock; route that one CommonJS request to the same stub.
type ModuleLoader = { _load: (request: string, ...rest: unknown[]) => unknown };
const loader = Module as unknown as ModuleLoader;
const originalLoad = loader._load;

describe('SettingsScreen accessibility', () => {
  beforeAll(() => {
    loader._load = (request, ...rest) => (
      request === '@/lib/api' ? { API_BASE_URL: 'https://api.example.test', api: { getCurrentUserIdentity: mocks.getIdentity, deleteAccount: mocks.deleteAccount, setTokenGetter: mocks.setTokenGetter } } : originalLoad(request, ...rest)
    );
  });
  afterAll(() => {
    loader._load = originalLoad;
  });

  beforeEach(() => {
    mocks.fontScale = 1;
    mocks.cachedOwner = undefined;
    mocks.recipePreferences = { ready: true, isPublic: true };
    mocks.saveRecipeDefaults.mockClear();
    mocks.countError = false;
    mocks.showDeveloperTools = true;
    mocks.setThemePreference.mockClear();
    mocks.setTextSize.mockClear();
    mocks.refetchCount.mockClear();
    for (const step of [mocks.forgetSignedIn, mocks.markMigrationSignedOut, mocks.clearVerifiedAccountOwner, mocks.clearAccountOnboarding,
      mocks.clearPendingPantry, mocks.clearAccountChatStorage, mocks.clearGroceryWidgetSession, mocks.eraseDeletedAccountGroceryWidget, mocks.cancelQueries,
      mocks.clearAllOfflineGroceryData, mocks.clearDrafts, mocks.signOut]) step.mockReset().mockResolvedValue(undefined);
    mocks.setTokenGetter.mockReset();
  });

  const order = (step: { mock: { invocationCallOrder: number[] } }) => step.mock.invocationCallOrder[0];
  const pressAlertButton = (text: string) =>
    mocks.alert.mock.calls.at(-1)![2].find((button: { text: string }) => button.text === text).onPress();
  async function deleteAccount() {
    mocks.alert.mockClear();
    mocks.getIdentity.mockReset().mockResolvedValue({ id: 'owner-a' });
    const renderer = await renderSettings();
    await act(async () => touchables(renderer).find(node => textOf(node).includes('Delete account'))!.props.onPress());
    await act(async () => pressAlertButton('Delete account'));
    await act(async () => pressAlertButton('Delete forever'));
  }
  const alerted = () => mocks.alert.mock.calls.filter(([title]) => title !== 'Delete account' && title !== 'Final confirmation');

  it('ends offline access and forgets the saved account before anything else at sign-out, and signs out last', async () => {
    mocks.alert.mockClear();
    const renderer = await renderSettings();
    await act(async () => touchables(renderer).find(node => textOf(node).includes('Sign out'))!.props.onPress());
    await act(async () => pressAlertButton('Sign out'));
    expect(mocks.clearVerifiedAccountOwner).toHaveBeenCalledWith('sess-1');
    expect(order(mocks.clearVerifiedAccountOwner)).toBeLessThan(order(mocks.forgetSignedIn));
    expect(order(mocks.forgetSignedIn)).toBeLessThan(order(mocks.markMigrationSignedOut));
    expect(order(mocks.markMigrationSignedOut)).toBeLessThan(order(mocks.clearAllOfflineGroceryData));
    expect(order(mocks.clearAllOfflineGroceryData)).toBeLessThan(order(mocks.signOut));
  });

  it('stays signed in, and says so, when the saved account can’t be forgotten', async () => {
    mocks.alert.mockClear();
    mocks.forgetSignedIn.mockRejectedValue(new Error('keychain locked'));
    const renderer = await renderSettings();
    await act(async () => touchables(renderer).find(node => textOf(node).includes('Sign out'))!.props.onPress());
    await act(async () => pressAlertButton('Sign out'));
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t sign out', expect.any(String));
    expect(mocks.clearAllOfflineGroceryData).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('deletes the account, forgets the saved account first, erases this phone, then signs out', async () => {
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    await deleteAccount();
    expect(mocks.deleteAccount).toHaveBeenCalledOnce();
    expect(order(mocks.deleteAccount)).toBeLessThan(order(mocks.forgetSignedIn));
    for (const step of [mocks.clearPendingPantry, mocks.clearVerifiedAccountOwner, mocks.clearAccountOnboarding, mocks.clearAllOfflineGroceryData, mocks.clearDrafts]) {
      expect(order(mocks.forgetSignedIn)).toBeLessThan(order(step));
      expect(order(step)).toBeLessThan(order(mocks.signOut));
    }
    expect(mocks.clearAllOfflineGroceryData).toHaveBeenCalledWith('owner-a');
    // Deletion ends this session's offline access for good, not just the current owner.
    expect(mocks.clearVerifiedAccountOwner).toHaveBeenCalledWith('sess-1');
    expect(alerted()).toEqual([]);
  });

  it('still erases this phone and signs out when a cleanup step fails after deletion, and says what was left', async () => {
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.forgetSignedIn.mockRejectedValue(new Error('keychain locked'));
    mocks.clearPendingPantry.mockRejectedValue(new Error('storage full'));
    mocks.clearVerifiedAccountOwner.mockRejectedValue(new Error('keychain locked'));
    await deleteAccount();
    expect(mocks.clearAccountOnboarding).toHaveBeenCalled();
    expect(mocks.clearAllOfflineGroceryData).toHaveBeenCalledWith('owner-a');
    expect(mocks.clearDrafts).toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalled();
    expect(alerted()).toEqual([['Account deleted', 'Some data saved on this device could not be removed. Uninstall Håfa Recipes to clear it.']]);
  });

  it('discards the widget’s pending edits before signing out, and says so when they can’t be removed', async () => {
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.eraseDeletedAccountGroceryWidget.mockRejectedValue(new Error('app group unavailable'));
    await deleteAccount();
    // Discarding the deleted owner first is what stops the sign-out retirement from archiving its edits.
    expect(mocks.eraseDeletedAccountGroceryWidget).toHaveBeenCalledWith('owner-a');
    expect(mocks.clearGroceryWidgetSession).not.toHaveBeenCalled();
    expect(order(mocks.eraseDeletedAccountGroceryWidget)).toBeLessThan(order(mocks.clearAllOfflineGroceryData));
    expect(order(mocks.eraseDeletedAccountGroceryWidget)).toBeLessThan(order(mocks.signOut));
    expect(mocks.clearAllOfflineGroceryData).toHaveBeenCalledWith('owner-a');
    expect(mocks.signOut).toHaveBeenCalled();
    expect(alerted()).toEqual([['Account deleted', 'Some data saved on this device could not be removed. Uninstall Håfa Recipes to clear it.']]);
  });

  it('says the account was deleted but this phone wasn’t fully cleared when sign-out fails too', async () => {
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.clearAllOfflineGroceryData.mockRejectedValue(new Error('storage full'));
    mocks.signOut.mockRejectedValue(new Error('offline'));
    await deleteAccount();
    expect(alerted()).toEqual([['Account deleted', expect.stringContaining('could not finish signing out or remove its saved data')]]);
  });

  it('leaves this phone as it was when the account can’t be deleted', async () => {
    mocks.deleteAccount.mockReset().mockRejectedValue(new Error('server error'));
    await deleteAccount();
    expect(mocks.forgetSignedIn).not.toHaveBeenCalled();
    expect(mocks.clearAllOfflineGroceryData).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(alerted()).toEqual([['Couldn’t delete your account', 'Please try again.']]);
  });

  it.each([undefined, { id: 'previous-owner' }])('does not delete an account before its stable owner is known for local cleanup (cached %s)', async cached => {
    mocks.cachedOwner = cached;
    mocks.alert.mockClear(); mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.getIdentity.mockRejectedValue(new Error('offline'));
    const renderer = await renderSettings();
    await act(async () => touchables(renderer).find(node => textOf(node).includes('Delete account'))!.props.onPress());
    await act(async () => mocks.alert.mock.calls.at(-1)![2].find((button: { text: string }) => button.text === 'Delete account').onPress());
    await act(async () => mocks.alert.mock.calls.at(-1)![2].find((button: { text: string }) => button.text === 'Delete forever').onPress());
    expect(mocks.getIdentity).toHaveBeenCalled();
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenLastCalledWith('Couldn’t delete your account', 'Please try again.');
  });

  it('starts the settings one under-header gap below the large title (UI-08)', async () => {
    const renderer = await renderSettings();
    const scroll = renderer.root.findAll(node => node.type === ('ScrollView' as unknown) && !!node.props.contentContainerStyle)[0];
    const style = Object.assign({}, ...[scroll.props.contentContainerStyle].flat(Infinity).filter(Boolean));
    expect(style.paddingTop).toBe(16);
  });

  it('shows what new recipes start as and saves a change to the account', async () => {
    const renderer = await renderSettings();

    const publicOption = byLabel(renderer, 'New recipes start as Public')!;
    const privateOption = byLabel(renderer, 'New recipes start as Private')!;
    expect(publicOption.props.accessibilityRole).toBe('radio');
    expect(publicOption.props.accessibilityState).toEqual({ checked: true, disabled: false });
    expect(privateOption.props.accessibilityState).toEqual({ checked: false, disabled: false });

    await act(async () => privateOption.props.onPress());
    expect(mocks.saveRecipeDefaults).toHaveBeenCalledExactlyOnceWith({ visibility: 'private' });
  });

  it('keeps the setting disabled until the account default has loaded', async () => {
    mocks.recipePreferences = { ready: false, isPublic: false };
    const renderer = await renderSettings();
    expect(byLabel(renderer, 'New recipes start as Public')!.props.disabled).toBe(true);
    await act(async () => byLabel(renderer, 'New recipes start as Public')!.props.onPress());
    expect(mocks.saveRecipeDefaults).not.toHaveBeenCalled();
  });

  it('marks Private when the account chose it', async () => {
    mocks.recipePreferences = { ready: true, isPublic: false };
    const renderer = await renderSettings();
    expect(byLabel(renderer, 'New recipes start as Private')!.props.accessibilityState).toEqual({ checked: true, disabled: false });
  });

  it('labels the theme segments and marks only the active theme selected', async () => {
    const renderer = await renderSettings();

    const expected = { 'Automatic theme': 'system', 'Light theme': 'light', 'Dark theme': 'dark' } as const;
    for (const [label, key] of Object.entries(expected)) {
      const option = byLabel(renderer, label)!;
      expect(option.type, label).toBe('Pressable');
      expect(option.props.accessibilityRole, label).toBe('button');
      expect(option.props.accessibilityState, label).toEqual({ selected: key === 'dark' });
    }

    await act(async () => byLabel(renderer, 'Light theme')!.props.onPress());
    expect(mocks.setThemePreference).toHaveBeenCalledWith('light');
  });

  it('labels the abbreviated text size segments and marks only the active size selected', async () => {
    const renderer = await renderSettings();

    const expected = {
      'Text size small': 'small',
      'Text size medium': 'medium',
      'Text size large': 'large',
      'Text size extra large': 'extra-large',
    } as const;
    for (const [label, key] of Object.entries(expected)) {
      const option = byLabel(renderer, label)!;
      expect(option.type, label).toBe('Pressable');
      expect(option.props.accessibilityRole, label).toBe('button');
      expect(option.props.accessibilityState, label).toEqual({ selected: key === 'large' });
    }

    await act(async () => byLabel(renderer, 'Text size extra large')!.props.onPress());
    expect(mocks.setTextSize).toHaveBeenCalledWith('extra-large');
  });

  it('exposes the timer sound picker options with their selected state', async () => {
    const renderer = await renderSettings();

    const options = ['Default', 'Bell', 'None'].map((label) => touchables(renderer)
      .find((node) => node.props.accessibilityState && 'selected' in node.props.accessibilityState
        && textOf(node).startsWith(label))!);
    expect(options.map((option) => option.props.accessibilityRole)).toEqual(['button', 'button', 'button']);
    expect(options.map((option) => option.props.accessibilityState.selected)).toEqual([false, true, false]);
  });

  it('reports the developer tools disclosure as expanded or collapsed', async () => {
    const renderer = await renderSettings();
    const toggle = () => touchables(renderer).find((node) => /developer tools$/.test(textOf(node)))!;

    expect(toggle().props.accessibilityRole).toBe('button');
    expect(toggle().props.accessibilityState).toEqual({ expanded: false });
    await act(async () => toggle().props.onPress());
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
  });

  it('hides the developer section from production builds', async () => {
    mocks.showDeveloperTools = false;
    const renderer = await renderSettings();

    const headers = renderer.root.findAllByType('SectionHeader' as unknown as React.ComponentType);
    expect(headers.map((header) => textOf(header))).not.toContain('Developer');
    expect(touchables(renderer).some((node) => /developer tools$/.test(textOf(node)))).toBe(false);
  });

  it('labels the recipe count retry action when the count fails to load', async () => {
    mocks.countError = true;
    const renderer = await renderSettings();

    const retry = byLabel(renderer, 'Try loading your recipe count again')!;
    expect(retry.props.accessibilityRole).toBe('button');
    await act(async () => retry.props.onPress());
    expect(mocks.refetchCount).toHaveBeenCalledOnce();
  });

  it('shows the Library total as a quiet account line', async () => {
    const renderer = await renderSettings();
    const all = renderer.root.findAll(() => true);

    expect(all.filter((node) => node.type === ('ThemedText' as unknown) && textOf(node) === '10 recipes in your library'))
      .toHaveLength(1);
    expect(all.filter((node) => node.type === ('SectionHeader' as unknown) && textOf(node) === 'Statistics'))
      .toHaveLength(0);
  });

  it('shows and updates the usage analytics switch', async () => {
    const renderer = await renderSettings();
    const toggle = () => renderer.root.findAll(node => node.type === ('Switch' as unknown))
      .find(node => node.props.accessibilityLabel === 'Share usage analytics')!;
    expect(toggle().props.value).toBe(true);
    await act(async () => toggle().props.onValueChange(false));
    expect(mocks.saveAnalyticsPreference).toHaveBeenCalledExactlyOnceWith(false);
    expect(toggle().props.value).toBe(false);
  });

  it('labels the profile save action', async () => {
    const renderer = await renderSettings();

    const save = byLabel(renderer, 'Save profile')!;
    expect(save.props.accessibilityRole).toBe('button');
    expect(save.props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('stacks Theme choices at largest text and lets About version and Timer Sound rows flex without clipping', async () => {
    mocks.fontScale = 3;
    const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
    const nativeParent = (node: ReactTestInstance) => {
      let cur = node.parent;
      while (cur && (cur.type as unknown) !== 'NativeView') cur = cur.parent;
      return cur!;
    };
    const renderer = await renderSettings();
    try {
      const autoBtn = byLabel(renderer, 'Automatic theme')!;
      const themeGroup = nativeParent(autoBtn);
      expect(flat(themeGroup.props.style).flexDirection).toBe('column');

      const versionNode = renderer.root.findAll(n => n.type === ('ThemedText' as unknown) && textOf(n).includes('Version'))[0];
      expect(flat(nativeParent(versionNode).props.style).flex).toBe(1);

      const timerSoundLabel = renderer.root.findAll(n => n.type === ('ThemedText' as unknown) && textOf(n) === 'Timer sound')[0];
      expect(flat(nativeParent(timerSoundLabel).props.style).flex).toBe(1);
    } finally {
      mocks.fontScale = 1;
      await act(async () => renderer.unmount());
    }
  });

  it('shows AI Voice picker without clipping rows at 300pt and includes a 44pt Close button', async () => {
    const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
    const renderer = await renderSettings();
    try {
      const voiceRow = touchables(renderer).find(n => textOf(n).includes('AI voice'))!;
      await act(async () => voiceRow.props.onPress());
      const closeBtn = byLabel(renderer, 'Close AI voice picker')!;
      expect(closeBtn).toBeDefined();
      expect(Number(flat(closeBtn.props.style).minWidth ?? 0)).toBeGreaterThanOrEqual(44);
      expect(Number(flat(closeBtn.props.style).minHeight ?? 0)).toBeGreaterThanOrEqual(44);

      const voiceModal = renderer.root.findAllByType('Modal' as unknown as React.ComponentType)
        .find(m => m.props.visible && textOf(m).includes('Alloy'))!;
      const scroll = voiceModal.findByType('ScrollView' as unknown as React.ComponentType);
      expect(flat(scroll.props.style).maxHeight).toBeUndefined();

      await act(async () => closeBtn.props.onPress());
      expect(renderer.root.findAllByType('Modal' as unknown as React.ComponentType)
        .some(m => m.props.visible && textOf(m).includes('Alloy'))).toBe(false);
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});
