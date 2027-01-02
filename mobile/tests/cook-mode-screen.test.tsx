import { offlineRecipes } from '../lib/offlineRecipes';
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean; __DEV__: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { __DEV__: boolean }).__DEV__ = false;

const mocks = vi.hoisted(() => ({
  fontScale: 1,
  setParams: vi.fn(),
  resetServings: vi.fn(async () => undefined),
  resumeAlert: vi.fn(async () => undefined),
  headerTitleStyle: undefined as any,
  params: { id: 'recipe-1' } as Record<string, string>,
  replace: vi.fn(),
  dismissTo: vi.fn(),
  routes: [{ name: 'recipe/[id]', params: { id: 'recipe-1' } }, { name: 'cook-mode/[id]', params: { id: 'recipe-1' } }] as Array<{ name: string; params?: Record<string, unknown> }>,
  pauseAlert: vi.fn(async () => undefined),
  storage: new Map<string, string>(),
  appStateListeners: [] as ((state: string) => void)[],
  vibrate: vi.fn(),
  pathname: '/cook-mode/recipe-1',
  impact: vi.fn(async (_style: string) => undefined),
  notification: vi.fn(async () => undefined),
  play: vi.fn(),
  seekTo: vi.fn(async () => undefined),
  hasScheduledNotification: vi.fn((_stepIndex: number) => false),
  scheduleTimerNotification: vi.fn(async () => undefined),
  cancelAllTimerNotifications: vi.fn(async () => undefined),
  back: vi.fn(),
  retryAlert: vi.fn().mockResolvedValue(undefined),
  openSettings: vi.fn().mockResolvedValue(undefined),
  permission: true as boolean | null,
  alertFailure: false,
  reduceMotionEnabled: false,
  reduceMotionLookup: null as Promise<boolean> | null,
  reduceMotionListeners: [] as ((enabled: boolean) => void)[],
  reduceMotionRemove: vi.fn(),
  slideValues: [] as number[],
  recipeQuery: {
    data: undefined as unknown,
    isLoading: false,
    error: null as unknown,
  },
}));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  class AnimatedValue {
    constructor(public value: number) {}
    setValue(value: number) {
      this.value = value;
      mocks.slideValues.push(value);
    }
    stopAnimation() {}
  }
  const instant = () => ({ start: (done?: () => void) => done?.() });
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => mocks.reduceMotionLookup ?? Promise.resolve(mocks.reduceMotionEnabled),
      addEventListener: (_event: string, listener: (enabled: boolean) => void) => {
        mocks.reduceMotionListeners.push(listener);
        return { remove: () => {
          mocks.reduceMotionRemove();
          mocks.reduceMotionListeners = mocks.reduceMotionListeners.filter((l) => l !== listener);
        } };
      },
    },
    Animated: { View: host('AnimatedView'), Value: AnimatedValue, timing: instant, parallel: instant },
    Easing: { bezier: () => (t: number) => t },
    AppState: {
      currentState: 'active',
      addEventListener: (_event: string, listener: (state: string) => void) => {
        mocks.appStateListeners.push(listener);
        return { remove: () => {
          mocks.appStateListeners = mocks.appStateListeners.filter((l) => l !== listener);
        } };
      },
    },
    Linking: { openSettings: mocks.openSettings },
    Dimensions: { get: () => ({ width: 400, height: 800 }) },
    useWindowDimensions: () => ({ width: 400, height: 800, fontScale: mocks.fontScale }),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: (props: Record<string, unknown>) => (props.visible ? ReactModule.createElement('Modal', props, props.children as React.ReactNode) : null),
    Platform: { OS: 'ios' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    StatusBar: host('StatusBar'),
    StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 0.5 },
    TextInput: host('TextInput'),
    TouchableOpacity: host('TouchableOpacity'),
    Vibration: { vibrate: mocks.vibrate },
    View: host('NativeView'),
  };
});
vi.mock('@/components/chrome/HeaderButton', () => ({ HeaderAskButton: 'HeaderAskButton', headerRightOptions: (render: () => unknown) => ({ headerRight: render }) }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: true }) }));
vi.mock('@/components/RecipeChatModal', () => ({ default: 'RecipeChatModal' }));
vi.mock('@/components/RecipeEquipment', () => ({ RecipeEquipmentList: 'RecipeEquipmentList' }));
vi.mock('@/components/chrome/SegmentedControl', () => ({ SegmentedControl: 'SegmentedControl' }));
vi.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Light: 'Light', Medium: 'Medium', Heavy: 'Heavy' },
  NotificationFeedbackType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  impactAsync: mocks.impact,
  notificationAsync: mocks.notification,
  selectionAsync: vi.fn(),
}));
vi.mock('expo-audio', () => ({
  createAudioPlayer: () => ({ play: mocks.play, seekTo: mocks.seekTo, remove: vi.fn() }),
}));
vi.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: vi.fn(), deactivateKeepAwake: vi.fn() }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => mocks.storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { mocks.storage.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { mocks.storage.delete(key); }),
    getAllKeys: async () => [...mocks.storage.keys()], multiRemove: async (keys: string[]) => keys.forEach(key => mocks.storage.delete(key)),
  },
}));
vi.mock('expo-router', () => {
  const Stack = () => null;
  Stack.Screen = (props: any) => { mocks.headerTitleStyle = props.options?.headerTitleStyle; return props.options?.headerLeft?.() ?? null; };
  return {
    Stack,
    useLocalSearchParams: () => mocks.params,
    useRouter: () => ({ back: mocks.back, replace: mocks.replace, dismissTo: mocks.dismissTo, setParams: mocks.setParams }),
    useNavigation: () => ({ getState: () => ({ routes: mocks.routes }) }),
    usePathname: () => mocks.pathname,
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: () => null }));
vi.mock('@/components/Themed', async () => {
  const ReactModule = await import('react');
  const host = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props, props.children as React.ReactNode);
  return { Button: host('Button'), PINNED_TEXT_SCALE: 1.6, TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),  Text: host('ThemedText'), View: host('ThemedView'), Card: host('ThemedCard'), useColors: () => ({ warning: '#f90' }) };
});
vi.mock('@/constants/Colors', () => ({ layout: { margin: 20, gridGap: 16, section: 32 }, fontFamily: { recipeTitle: 'Fraunces_500Medium' },
  default: {
    dark: {
      text: '#F8F0E7',
      textSecondary: '#B8AEA2',
      textMuted: '#A79D92',
      background: '#101411',
      backgroundSecondary: '#171D1A',
      backgroundElevated: '#202820',
      border: '#2D352F',
      actionText: '#69C8BA',
    },
  },
  brand: { reef: '#155C52', reefHighlight: '#0aa' },
  fontSize: { xs: 11, sm: 13, md: 15, lg: 18, xl: 20, xxl: 24 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { sm: 4, md: 14, lg: 20, xl: 28, full: 9999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
}));
vi.mock('@/hooks/useRecipes', () => ({ useRecipe: () => mocks.recipeQuery }));
vi.mock('@/hooks/useTimerSound', () => ({
  useTimerSoundPreference: () => ({ soundPreference: 'default' }),
  getTimerSoundFile: () => 'timer.mp3',
}));
vi.mock('@/hooks/useBackgroundTimer', () => ({
  cookTimerScope: (_generation: string, id: string) => id,
  hasScheduledAlert: () => false,
  cancelTimerAlert: vi.fn(async () => undefined),
  restoreTimerAlerts: async () => undefined,
  useBackgroundTimer: () => ({
    hasPermission: mocks.permission,
    retryFailedAlerts: mocks.retryAlert,
    hasAlertFailure: mocks.alertFailure,
    alertStatus: () => 'scheduled',
    scheduleTimerNotification: mocks.scheduleTimerNotification,
    cancelTimerNotification: vi.fn(async () => undefined),
    cancelAllTimerNotifications: mocks.cancelAllTimerNotifications,
    pauseTimerNotification: mocks.pauseAlert,
    resumeTimerNotification: mocks.resumeAlert,
    hasScheduledNotification: mocks.hasScheduledNotification,
  }),
}));
vi.mock('@/hooks/useTextSize', () => ({ useTextSize: () => ({ scaleFontSize: (n: number) => n }) }));
vi.mock('@/components/CookIngredientsList', () => ({ CookIngredientsList: 'CookIngredientsList' }));
vi.mock('@/hooks/useScaledServings', () => ({ useScaledServings: () => ({ resetServings: mocks.resetServings }) }));

import { TextScaleContext } from '@/components/Themed';
import { TimerProvider, useTimerContext } from '@/contexts/TimerContext';
import CookModeScreen from '../app/cook-mode/[id]';

let timerContext!: ReturnType<typeof useTimerContext>;
function TimerProbe() { timerContext = useTimerContext(); return null; }

const RECIPE = {
  id: 'recipe-1',
  extracted: {
    title: 'Red Rice',
    servings: 4,
    components: [{
      name: 'Main',
      ingredients: [],
      steps: ['Rinse the rice.', 'Simmer for 1 minute.', 'Rest the rice.', 'Serve.'],
    }],
  },
};

const STEP_KEY = 'cook_mode_step_recipe-1';

function textOf(node: ReactTestInstance | string | number): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node.children.map(textOf).join('');
}

function stepCounter(renderer: ReactTestRenderer): string {
  return renderer.root.findAllByType('ThemedText' as unknown as React.ComponentType)
    .map(textOf)
    .find((text) => /^Step \d+ of \d+$/.test(text))!;
}

function buttons(renderer: ReactTestRenderer) {
  return renderer.root.findAllByType('TouchableOpacity' as unknown as React.ComponentType);
}

function buttonByLabel(renderer: ReactTestRenderer, label: string) {
  return buttons(renderer).find((node) => node.props.accessibilityLabel === label)!;
}

function buttonByText(renderer: ReactTestRenderer, text: string) {
  return buttons(renderer).find((node) => textOf(node) === text)!;
}

/** Heavy impact is only used for timer completion in cook mode. */
function completionHaptics() {
  return mocks.impact.mock.calls.filter(([style]) => style === 'Heavy').length;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

async function renderScreen(textScale = 1): Promise<ReactTestRenderer> {
  let renderer: ReactTestRenderer;
  await act(async () => {
    const screen = <TimerProvider><TimerProbe /><CookModeScreen /></TimerProvider>;
    renderer = create(textScale === 1 ? screen : <TextScaleContext.Provider value={textScale}>{screen}</TextScaleContext.Provider>);
  });
  await flush();
  return renderer!;
}

/** Open cook mode on the timed step (index 1) via the saved-step restore. */
async function renderOnTimedStep() {
  mocks.storage.set(STEP_KEY, '1');
  const renderer = await renderScreen();
  expect(stepCounter(renderer)).toBe('Step 2 of 4');
  const start = buttonByText(renderer, 'Start 1 min timer');
  expect(start.props.accessibilityLabel).toBe('Start 1 min timer');
  await act(async () => start.props.onPress());
  expect(mocks.scheduleTimerNotification).toHaveBeenCalledWith(1, 60, 'Simmer for 1 minute.', 'default', expect.any(Number));
  return renderer;
}

async function advance(ms: number) {
  await act(async () => { vi.advanceTimersByTime(ms); });
}

describe('CookModeScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T12:00:00Z') });
    mocks.params = { id: 'recipe-1' };
    mocks.replace.mockClear();
    mocks.dismissTo.mockClear();
    mocks.routes = [{ name: 'recipe/[id]', params: { id: 'recipe-1' } }, { name: 'cook-mode/[id]', params: { id: 'recipe-1' } }];
    mocks.storage.clear();
    mocks.permission = true; mocks.alertFailure = false; mocks.openSettings.mockClear();
    mocks.appStateListeners = [];
    mocks.recipeQuery.data = RECIPE;
    mocks.recipeQuery.isLoading = false;
    mocks.recipeQuery.error = null;
    mocks.hasScheduledNotification.mockReset();
    mocks.hasScheduledNotification.mockReturnValue(false);
    mocks.vibrate.mockClear();
    mocks.impact.mockClear();
    mocks.notification.mockClear();
    mocks.play.mockClear();
    mocks.seekTo.mockClear();
    mocks.scheduleTimerNotification.mockClear();
    mocks.setParams.mockClear(); mocks.resetServings.mockClear(); mocks.resumeAlert.mockClear();
    mocks.back.mockClear();
    mocks.reduceMotionEnabled = false;
    mocks.reduceMotionLookup = null;
    mocks.reduceMotionListeners = [];
    mocks.reduceMotionRemove.mockClear();
    mocks.slideValues = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['denied', 'failed'])('distinguishes the running clock from an unavailable alert (%s)', async (reason) => {
    mocks.permission = reason === 'denied' ? false : true;
    mocks.alertFailure = reason === 'failed';
    const r = await renderOnTimedStep();
    expect(textOf(r.root)).toContain('Alerts are off outside the app');
    expect(textOf(r.root)).toContain('Clock running · No alert scheduled');
    await advance(1000);
    expect(textOf(r.root)).toContain('0:59');
    await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
    expect(textOf(r.root)).toContain('Alerts are off outside the app');
    if (reason === 'denied') {
      await act(async () => buttonByLabel(r, 'Open notification settings').props.onPress());
      expect(mocks.openSettings).toHaveBeenCalledOnce();
    } else {
      await act(async () => buttonByLabel(r, 'Retry alert').props.onPress());
      expect(mocks.retryAlert).toHaveBeenCalledOnce();
    }
    await act(async () => r.unmount());
  });

  it('keeps Back and Next pinned when an alert problem appears after a timer starts (UI-07)', async () => {
    mocks.alertFailure = true;
    const r = await renderOnTimedStep();
    const order = buttons(r).map((node) => node.props.accessibilityLabel);
    // The alert row sits above the navigation, so the bottom-pinned Back and Next never move up.
    expect(order.indexOf('Retry alert')).toBeGreaterThan(-1);
    expect(order.indexOf('Retry alert')).toBeLessThan(order.indexOf('Previous step'));
    expect(order.indexOf('Retry alert')).toBeLessThan(order.indexOf('Next step'));
    await act(async () => r.unmount());
  });

  it('draws one progress mark per step and fills them up to the current one', async () => {
    const r = await renderScreen();
    const filled = () => r.root.findByProps({ nativeID: 'cook-progress' }).props.children.map((mark: any) => Boolean([mark.props.style].flat()[1]));
    expect(filled()).toEqual([true, false, false, false]);
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    expect(filled()).toEqual([true, true, false, false]);
    await act(async () => r.unmount());
  });

  it('keeps the timer directly under its step, and room for its status line from the start (UI-07)', async () => {
    mocks.storage.set(STEP_KEY, '1');
    const r = await renderScreen();
    const all = textOf(r.root);
    expect(all.indexOf('Simmer for 1 minute.')).toBeLessThan(all.indexOf('Start 1 min timer'));
    expect(all.indexOf('Start 1 min timer')).toBeLessThan(all.indexOf('Next  Rest the rice.'));
    // The timer's row, and the line under it.
    const reserved = () => [60, 20].map((height) => r.root.findAll((node) => [node.props.style].flat(3).some((style: any) => style?.minHeight === height) && typeof node.type === 'string').length);
    expect(reserved()).toEqual([1, 1]);
    await act(async () => buttonByText(r, 'Start 1 min timer').props.onPress());
    expect(textOf(r.root)).toContain('Clock running');
    expect(reserved()).toEqual([1, 1]);
    await act(async () => r.unmount());
  });

  it('says when the timer is paused, not only with an icon', async () => {
    const r = await renderOnTimedStep();
    const readout = () => r.root.findByProps({ accessibilityRole: 'timer' }).props.accessibilityLabel;
    expect(readout()).toBe('Timer, 1:00 left');
    await act(async () => buttonByLabel(r, 'Pause timer').props.onPress());
    expect(readout()).toBe('Timer, 1:00 left, paused');
    await act(async () => r.unmount());
  });

  it('lists what the step uses, scaled, and says when an amount covers more than this step', async () => {
    mocks.params = { id: 'recipe-1', scaleFactor: '2', servings: '8' };
    mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, components: [{
      name: 'Main',
      ingredients: [
        { quantity: '3', unit: 'cups', name: 'medium-grain rice' },
        { quantity: '1/2', unit: null, name: 'onion, finely chopped' },
        { quantity: null, unit: null, name: 'salt, to taste' },
      ],
      steps: ['Rinse the rice.', 'Add the onion, rice and salt. Sear 2 minutes per side.', 'Serve.'],
    }] } };
    const r = await renderScreen();
    expect(textOf(r.root)).toContain('For this stepAmount is for the whole recipe6 cups medium-grain rice');
    expect(textOf(r.root)).not.toContain('onion, finely chopped');
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    expect(textOf(r.root)).toContain('1 onion, finely chopped');
    expect(textOf(r.root)).not.toContain('chopped For');
    expect(textOf(r.root)).toContain('Times one side. Restart it when you turn.');
    expect(textOf(r.root)).not.toContain('Amount not stated');
    expect(textOf(r.root)).toContain('salt, to taste');
    expect(textOf(r.root)).not.toContain('to taste salt');
    await act(async () => buttonByText(r, 'Start 2 min timer').props.onPress());
    expect(textOf(r.root)).toContain('Times one side · ');
    await act(async () => buttonByLabel(r, 'Stop timer').props.onPress());
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    expect(textOf(r.root)).not.toContain('For this step');
    await act(async () => r.unmount());
  });

  it('names the part an amount covers, and marks only that amount when the others are for this step', async () => {
    const need = (name: string) => ({ quantity: '2', unit: 'tbsp', name });
    mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, components: [
      { name: 'Fish', ingredients: [need('capers')], steps: ['Add the capers.'] },
      { name: 'Sauce', ingredients: [need('honey'), need('mustard')], steps: ['Whisk the honey and mustard.', 'Brush with honey.'] },
    ] } };
    const r = await renderScreen();
    expect(textOf(r.root)).toContain('For this step2 tbsp capers');
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    expect(textOf(r.root)).toContain('For this step2 tbsp honeyFor all of Sauce2 tbsp mustard');
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    expect(textOf(r.root)).toContain('For this stepAmount is for all of Sauce2 tbsp honey');
    await act(async () => r.unmount());
  });

  it('shows the last step when the recipe got shorter while it was open', async () => {
    mocks.storage.set(STEP_KEY, '3');
    const r = await renderScreen();
    mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, components: [{ name: 'Main', ingredients: [], steps: ['Only step.'] }] } };
    await act(async () => r.update(<TimerProvider><TimerProbe /><CookModeScreen /></TimerProvider>));
    expect(textOf(r.root)).toContain('Only step.');
    expect(textOf(r.root)).toContain('Step 1 of 1');
    expect(buttonByLabel(r, 'Previous step').props.disabled).toBe(true);
    expect(buttonByLabel(r, 'Finish recipe')).toBeTruthy();
    await act(async () => r.unmount());
  });

  it('keeps the scaled serving context with the timer, for reopening from the floating pill', async () => {
    mocks.params = { id: 'recipe-1', scaleFactor: '2', servings: '8' };
    const renderer = await renderOnTimedStep();
    await act(async () => renderer.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
    expect(textOf(renderer.root)).toContain('8 servings, up from 4');
    expect([...timerContext.timers.values()]).toMatchObject([{ recipeId: 'recipe-1', recipeTitle: 'Red Rice', scaleFactor: 2, servings: 8 }]);
    await act(async () => renderer.unmount());
  });

  describe('timers beyond the step on screen', () => {
    beforeEach(async () => { await offlineRecipes.bindSubject(null); });
    afterEach(async () => { await offlineRecipes.clear(); });

    it('keeps a running timer in view on every step and in Ingredients, and goes back to its step', async () => {
      const r = await renderOnTimedStep();
      expect(buttonByLabel(r, 'Step 2 timer, 1:00 left')).toBeUndefined();
      await act(async () => buttonByLabel(r, 'Next step').props.onPress());
      expect(stepCounter(r)).toBe('Step 3 of 4');
      await advance(10_000);
      expect(buttonByLabel(r, 'Step 2 timer, 0:50 left')).toBeDefined();
      await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
      await act(async () => buttonByLabel(r, 'Step 2 timer, 0:50 left').props.onPress());
      expect(stepCounter(r)).toBe('Step 2 of 4');
      expect(textOf(r.root)).toContain('0:50');
      expect(buttonByText(r, 'Start 1 min timer')).toBeUndefined();
      await act(async () => r.unmount());
    });

    it('brings a timer back after the app is force-closed instead of offering to start it again', async () => {
      const first = await renderOnTimedStep();
      await flush();
      await act(async () => first.unmount());
      await advance(20_000);
      const r = await renderScreen();
      expect(stepCounter(r)).toBe('Step 2 of 4');
      expect(textOf(r.root)).toContain('0:40');
      expect(buttonByText(r, 'Start 1 min timer')).toBeUndefined();
      await advance(40_000);
      expect(textOf(r.root)).toContain('Timer done');
      await act(async () => r.unmount());
    });

    it('alerts for a timer on another step and lets the cook put it away', async () => {
      const r = await renderOnTimedStep();
      await act(async () => buttonByLabel(r, 'Next step').props.onPress());
      await advance(60_000);
      await flush();
      expect(mocks.vibrate).toHaveBeenCalledOnce();
      expect(buttonByLabel(r, 'Step 2, 1 min timer done')).toBeDefined();
      await act(async () => buttonByLabel(r, 'Put Step 2, 1 min timer away').props.onPress());
      expect(timerContext.timers.size).toBe(0);
      await act(async () => r.unmount());
    });

    it('shows a timer from another recipe and opens that recipe at the timer\'s step', async () => {
      mocks.storage.set('cook_mode_step_recipe-2', '3');
      const r = await renderScreen();
      await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
      await act(async () => timerContext.setTimer({ recipeId: 'recipe-2', recipeTitle: 'Kelaguen', stepIndex: 1, stepText: 'Rest', sound: 'default',
        remaining: 30, total: 30, isPaused: false, endTime: Date.now() + 30_000, scaleFactor: 2, servings: 8 }));
      await act(async () => buttonByLabel(r, 'Step 2, Kelaguen timer, 0:30 left').props.onPress());
      expect(mocks.replace).toHaveBeenCalledWith({
        pathname: '/cook-mode/[id]',
        params: {
          id: 'recipe-2',
          scaleFactor: '2',
          servings: '8',
          from: JSON.stringify({ title: 'Red Rice', params: { id: 'recipe-1' } }),
        },
      });
      // Expo Router reuses the screen; it must not carry over the Ingredients view or the old step.
      mocks.params = { id: 'recipe-2' };
      await act(async () => r.update(<TimerProvider><TimerProbe /><CookModeScreen /></TimerProvider>));
      await flush();
      expect(stepCounter(r)).toBe('Step 2 of 4');
      expect(textOf(r.root)).toContain('0:30');
      await act(async () => r.unmount());
    });

    it('pauses at once, so a slow phone cannot bring back a stopped timer', async () => {
      const r = await renderOnTimedStep();
      let finish!: () => void;
      mocks.pauseAlert.mockImplementationOnce(() => new Promise<undefined>(done => { finish = () => done(undefined); }));
      await act(async () => { buttonByLabel(r, 'Pause timer').props.onPress(); });
      expect(textOf(r.root)).toContain('Clock paused');
      await act(async () => buttonByLabel(r, 'Stop timer').props.onPress());
      await act(async () => finish());
      expect(timerContext.timers.size).toBe(0);
      await act(async () => r.unmount());
    });

    it('keeps a counting timer after Done Cooking and says so', async () => {
      const r = await renderOnTimedStep();
      await act(async () => buttonByLabel(r, 'Next step').props.onPress());
      await act(async () => buttonByLabel(r, 'Next step').props.onPress());
      await act(async () => buttonByLabel(r, 'Finish recipe').props.onPress());
      expect(textOf(r.root)).toContain('1 timer is still running.');
      await act(async () => buttonByText(r, 'Done cooking').props.onPress());
      expect(timerContext.timers.size).toBe(1);
      await act(async () => r.unmount());
    });
  });

  describe('a step with several times, or none', () => {
    const open = async (...steps: string[]) => {
      mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, components: [{ name: 'Main', ingredients: [{ quantity: '2', unit: 'cups', name: 'rice' }], steps }] } };
      return renderScreen();
    };
    const press = (r: ReactTestRenderer, label: string) => act(async () => buttonByLabel(r, label).props.onPress());

    it('runs a timer for each time, each with its own name, status and alert', async () => {
      mocks.hasScheduledNotification.mockImplementation((key) => key === 1000);
      const r = await open('Grill the rice 45 minutes, baste, then 30 minutes more.');
      await press(r, 'Start 45 min timer');
      await press(r, 'Start 30 min timer');
      expect(mocks.scheduleTimerNotification.mock.calls.map(([key, seconds]: any) => [key, seconds])).toEqual([[0, 2700], [1000, 1800]]);
      expect(textOf(r.root)).toContain('Clock running · No alert scheduled');
      expect(textOf(r.root)).toContain('Clock running · Alert scheduled');
      await press(r, 'Pause 45 min timer');
      expect(textOf(r.root)).toContain('Clock paused · Alert paused');
      await press(r, 'Stop 30 min timer');
      expect([...timerContext.timers.keys()]).toEqual(['recipe-1:0']);
      await act(async () => r.unmount());
    });

    it('leaves a running timer alone when the second tap lands on the closing dialog', async () => {
      const r = await open('Grill 45 minutes, baste, then 30 minutes more.');
      await press(r, 'Start 45 min timer');
      await act(async () => buttonByText(r, 'Another time').props.onPress());
      const again = buttonByLabel(r, 'Start 10 minute timer').props.onPress, dialog = r.root.findAll((node) => typeof node.props.onStart === 'function' && 'visible' in node.props)[0];
      await act(async () => again());
      await act(async () => dialog.props.onStart(600));
      expect([...timerContext.timers.values()].map(({ stepIndex, total }) => [stepIndex, total])).toEqual([[0, 2700], [2000, 600]]);
      await act(async () => r.unmount());
    });

    it('keeps a timer set by hand right under a step with no time, with its alert status', async () => {
      const r = await open('Add the rice.', 'Serve.');
      const all = () => textOf(r.root);
      expect(all().indexOf('Add timer')).toBeLessThan(all().indexOf('For this step'));
      await act(async () => buttonByText(r, 'Add timer').props.onPress());
      await press(r, 'Start 5 minute timer');
      expect(all()).toContain('Clock running · No alert scheduled');
      expect(all().indexOf('5:00')).toBeLessThan(all().indexOf('For this step'));
      await press(r, 'Pause timer');
      expect(all()).toContain('Clock paused · Alert paused');
      await act(async () => r.unmount());
    });

    it('resumes a timer with the words it was started with', async () => {
      const r = await open('Simmer for 1 minute.');
      await press(r, 'Start 1 min timer');
      await press(r, 'Pause timer');
      await press(r, 'Resume timer');
      expect(mocks.resumeAlert).toHaveBeenCalledWith(0, 60, 'Simmer for 1 minute.', 'default', expect.any(Number));
      await act(async () => r.unmount());
    });

    it.each([1, 2])('says there is more below on a long step at text scale %s, wherever the last one was scrolled to', async (fontScale) => {
      mocks.fontScale = fontScale;
      const r = await open('Simmer for 1 minute.', 'Rest for 2 minutes.');
      const scroll = () => r.root.findAllByType('ScrollView' as any)[0].props;
      const measure = () => act(async () => { scroll().onLayout({ nativeEvent: { layout: { height: 300 } } }); scroll().onContentSizeChange(320, 700); });
      try {
        await measure();
        expect(textOf(r.root)).toContain('More below');
        await act(async () => scroll().onScroll({ nativeEvent: { contentOffset: { y: 400 } } }));
        expect(textOf(r.root)).not.toContain('More below');
        await act(async () => scroll().onScroll({ nativeEvent: { contentOffset: { y: 0 } } }));
        expect(textOf(r.root)).toContain('More below');
        expect(buttonByText(r, 'More below').props.accessibilityElementsHidden).toBe(true);
        await press(r, 'Next step');
        expect(textOf(r.root)).not.toContain('More below');
        await measure();
        expect(textOf(r.root)).toContain('More below');
      } finally { mocks.fontScale = 1; await act(async () => r.unmount()); }
    });

    it('doesn’t call the empty space under a step’s last ingredient more', async () => {
      const r = await open('Add the rice.');
      expect(textOf(r.root)).toContain('For this step');
      const scroll = r.root.findAllByType('ScrollView' as any)[0].props;
      const measure = (content: number) => act(async () => { scroll.onLayout({ nativeEvent: { layout: { height: 300 } } }); scroll.onContentSizeChange(320, content); });
      await measure(336);
      expect(textOf(r.root)).not.toContain('More below');
      await measure(360);
      expect(textOf(r.root)).toContain('More below');
      await act(async () => r.unmount());

      // No ingredient, so it ends with the timer's own empty line.
      const plain = await open('Serve warm.');
      expect(textOf(plain.root)).not.toContain('For this step');
      const end = plain.root.findAllByType('ScrollView' as any)[0].props;
      await act(async () => { end.onLayout({ nativeEvent: { layout: { height: 300 } } }); end.onContentSizeChange(320, 352); });
      expect(textOf(plain.root)).not.toContain('More below');
      await act(async () => end.onContentSizeChange(320, 380));
      expect(textOf(plain.root)).toContain('More below');
      await act(async () => plain.unmount());
    });
  });

  it('opens the equipment from the first step', async () => {
    mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, equipment: ['Large pot', 'Whisk'] } };
    const r = await renderScreen();
    await act(async () => buttonByLabel(r, 'Get out: Large pot, Whisk').props.onPress());
    expect(r.root.findByType('SegmentedControl' as any).props.value).toBe('equipment');
    expect(r.root.findByType('RecipeEquipmentList' as any).props.equipment).toEqual(['Large pot', 'Whisk']);
    await act(async () => r.unmount());
  });

  it('goes back to the recipe’s own servings, and offers it only when the recipe says how many', async () => {
    mocks.params = { id: 'recipe-1', scaleFactor: '2', servings: '8' };
    const r = await renderScreen();
    await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
    await act(async () => buttonByLabel(r, 'Go back to 4 servings').props.onPress());
    expect(mocks.resetServings).toHaveBeenCalledOnce();
    expect(mocks.setParams).toHaveBeenCalledWith({ scaleFactor: undefined, servings: undefined, planned: undefined });
    for (const servings of [0, null]) {
      mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, servings, components: [{ name: 'Main', ingredients: [], steps: ['Add 2 cups rice.'] }] } };
      await act(async () => r.update(<TimerProvider><TimerProbe /><CookModeScreen /></TimerProvider>));
      expect(buttons(r).map(textOf).filter((text) => text.startsWith('Back to'))).toEqual([]);
      await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('steps'));
      expect(r.root.findAll((node) => String(node.type) === 'ScrollView' && node.children.includes('0'))).toEqual([]);
      await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
    }
    await act(async () => r.unmount());
  });

  it('lists an older recipe’s ingredients when its parts are empty', async () => {
    const ingredients = [{ quantity: '2', unit: 'cups', name: 'rice' }];
    mocks.recipeQuery.data = { ...RECIPE, extracted: { ...RECIPE.extracted, components: [], steps: ['Boil water.'], ingredients } };
    const r = await renderScreen();
    expect(textOf(r.root)).toContain('Also in this recipe  rice');
    await act(async () => r.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
    expect(r.root.findByType('CookIngredientsList' as any).props.ingredients).toEqual(ingredients);
    await act(async () => r.unmount());
  });

  it.each([['Red Rice', 'Back to Red Rice'], [' ', 'Go back']])('offers the way back to the recipe a timer came from (%s)', async (title, label) => {
    mocks.params = { id: 'recipe-1', from: JSON.stringify({ title, params: { id: 'recipe-2' } }) };
    const r = await renderScreen();
    await act(async () => buttonByLabel(r, label).props.onPress());
    expect(mocks.replace).toHaveBeenCalledWith({ pathname: '/cook-mode/[id]', params: { id: 'recipe-2' } });
    await act(async () => r.unmount());
  });

  it('offers the step they were on after going to another step’s timer', async () => {
    const r = await renderOnTimedStep();
    await act(async () => buttonByLabel(r, 'Next step').props.onPress());
    await act(async () => buttonByLabel(r, 'Step 2 timer, 1:00 left').props.onPress());
    expect(stepCounter(r)).toBe('Step 2 of 4');
    await act(async () => buttonByLabel(r, 'Back to step 3').props.onPress());
    expect(stepCounter(r)).toBe('Step 3 of 4');
    expect(buttonByLabel(r, 'Back to step 3')).toBeUndefined();
    await act(async () => r.unmount());
  });

  it('ends on a page that scrolls, with a way back to the last step and to a note', async () => {
    mocks.storage.set(STEP_KEY, '3');
    const r = await renderScreen();
    await act(async () => buttonByLabel(r, 'Finish recipe').props.onPress());
    const scroll = r.root.findByType('Modal' as any).findByType('ScrollView' as any);
    for (const text of ['Done cooking', 'Add a note', 'Back to the last step']) expect(textOf(scroll)).toContain(text);
    await act(async () => buttonByText(r, 'Back to the last step').props.onPress());
    expect(stepCounter(r)).toBe('Step 4 of 4');
    expect(r.root.findAllByType('Modal' as any)).toHaveLength(0);
    await act(async () => buttonByLabel(r, 'Finish recipe').props.onPress());
    await act(async () => buttonByText(r, 'Add a note').props.onPress());
    expect(mocks.dismissTo).toHaveBeenCalledWith({ pathname: '/recipe/[id]', params: { id: 'recipe-1', note: 'add' } });
    await act(async () => r.unmount());
  });

  describe('timer completion', () => {
    it('alerts exactly once when a foreground timer finishes', async () => {
      const renderer = await renderOnTimedStep();

      await advance(59_000);
      expect(mocks.vibrate).not.toHaveBeenCalled();

      await advance(1_000);
      await flush();
      expect(textOf(renderer.root)).toContain('Timer done');
      expect(completionHaptics()).toBe(1);
      expect(mocks.vibrate).toHaveBeenCalledOnce();
      expect(mocks.vibrate).toHaveBeenCalledWith([0, 500, 200, 500, 200, 500]);
      expect(mocks.seekTo).toHaveBeenCalledWith(0);
      expect(mocks.play).toHaveBeenCalledOnce();

      // Further ticks and re-renders must not replay the alert.
      await advance(10_000);
      await act(async () => renderer.root.findByType('SegmentedControl' as any).props.onChange('ingredients'));
      await flush();
      expect(completionHaptics()).toBe(1);
      expect(mocks.vibrate).toHaveBeenCalledOnce();
      expect(mocks.play).toHaveBeenCalledOnce();
    });

    it('leaves the alert to the app-wide notice while another screen is on top', async () => {
      const renderer = await renderOnTimedStep();
      try {
        mocks.pathname = '/';
        await advance(60_000);
        await flush();
        expect(textOf(renderer.root)).toContain('Timer done');
        expect(mocks.vibrate).not.toHaveBeenCalled();
        expect(mocks.play).not.toHaveBeenCalled();
      } finally { mocks.pathname = '/cook-mode/recipe-1'; }
    });

    it('does not double-alert a timer that finished in the background with a scheduled notification', async () => {
      mocks.hasScheduledNotification.mockReturnValue(true);
      await renderOnTimedStep();

      await act(async () => mocks.appStateListeners.forEach((listener) => listener('background')));
      await advance(90_000);
      await act(async () => mocks.appStateListeners.forEach((listener) => listener('active')));
      await advance(2_000);
      await flush();

      expect(mocks.hasScheduledNotification).toHaveBeenCalledWith(1);
      expect(completionHaptics()).toBe(0);
      expect(mocks.vibrate).not.toHaveBeenCalled();
      expect(mocks.play).not.toHaveBeenCalled();
    });

    it('still alerts in-app for a background-finished timer when no notification was scheduled', async () => {
      mocks.hasScheduledNotification.mockReturnValue(false);
      await renderOnTimedStep();

      await act(async () => mocks.appStateListeners.forEach((listener) => listener('background')));
      await advance(90_000);
      await act(async () => mocks.appStateListeners.forEach((listener) => listener('active')));
      await flush();

      expect(completionHaptics()).toBe(1);
      expect(mocks.vibrate).toHaveBeenCalledOnce();
      expect(mocks.play).toHaveBeenCalledOnce();
    });
  });

  describe('step navigation', () => {
    it('advances immediately on each tap so rapid taps are never dropped', async () => {
      const renderer = await renderScreen();
      expect(stepCounter(renderer)).toBe('Step 1 of 4');

      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(stepCounter(renderer)).toBe('Step 3 of 4');

      await act(async () => buttonByLabel(renderer, 'Previous step').props.onPress());
      expect(stepCounter(renderer)).toBe('Step 2 of 4');
    });

    // Both Animated values record setValue: the slide offset first, then opacity 0.
    const lastOffset = () => mocks.slideValues[mocks.slideValues.length - 2];

    it('crossfades each step in place, with no slide in either direction or under Reduce Motion', async () => {
      const renderer = await renderScreen();
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(Math.abs(lastOffset())).toBe(0);
      await act(async () => buttonByLabel(renderer, 'Previous step').props.onPress());
      expect(Math.abs(lastOffset())).toBe(0);

      await act(async () => mocks.reduceMotionListeners.forEach((listener) => listener(true)));
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(Math.abs(lastOffset())).toBe(0);
    });

    it('keeps a Reduce Motion change that arrives before the initial lookup resolves', async () => {
      let resolveLookup!: (enabled: boolean) => void;
      mocks.reduceMotionLookup = new Promise((resolve) => { resolveLookup = resolve; });
      const renderer = await renderScreen();

      await act(async () => mocks.reduceMotionListeners.forEach((listener) => listener(true)));
      await act(async () => resolveLookup(false));
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(lastOffset()).toBe(0);
    });

    it('honours Reduce Motion from the initial lookup and removes its listener on unmount', async () => {
      mocks.reduceMotionEnabled = true;
      const renderer = await renderScreen();
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(lastOffset()).toBe(0);

      await act(async () => renderer.unmount());
      expect(mocks.reduceMotionRemove).toHaveBeenCalledOnce();
      expect(mocks.reduceMotionListeners).toHaveLength(0);
    });
  });

  describe('saved step', () => {
    it('resumes a cold open at the saved step instead of overwriting it with step 0', async () => {
      mocks.storage.set(STEP_KEY, '2');
      mocks.recipeQuery.data = undefined;
      mocks.recipeQuery.isLoading = true;
      let renderer: ReactTestRenderer;
      await act(async () => {
        renderer = create(<TimerProvider><CookModeScreen /></TimerProvider>);
      });
      await flush();
      // Still loading: progress must not have been reset.
      expect(mocks.storage.get(STEP_KEY)).toBe('2');

      mocks.recipeQuery.data = RECIPE;
      mocks.recipeQuery.isLoading = false;
      await act(async () => renderer!.update(<TimerProvider><CookModeScreen /></TimerProvider>));
      await flush();

      expect(stepCounter(renderer!)).toBe('Step 3 of 4');
      expect(mocks.storage.get(STEP_KEY)).toBe('2');
    });
  });

  describe('cached cooking continuity', () => {
    it('retires the mounted Cook Mode steps when its stable-owner generation changes', async () => {
      await offlineRecipes.bindSubject('cook-subject'); await offlineRecipes.verify('cook-subject', 'owner-a');
      const renderer = await renderScreen();
      expect(textOf(renderer.root)).toContain('Rinse the rice.');
      mocks.recipeQuery.data = undefined;
      await act(async () => { await offlineRecipes.verify('cook-subject', 'owner-b'); });
      expect(textOf(renderer.root)).not.toContain('Rinse the rice.');
      expect(buttonByLabel(renderer, 'Next step')).toBeUndefined();
      expect(mocks.cancelAllTimerNotifications).toHaveBeenCalled();
      await act(async () => { renderer.unmount(); await offlineRecipes.clear(); });
    });

    it('keeps steps and controls usable after a transient refetch failure', async () => {
      mocks.recipeQuery.error = new Error('Network unavailable');
      const renderer = await renderScreen();
      expect(buttonByLabel(renderer, 'Next step')).toBeTruthy();
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      expect(stepCounter(renderer)).toBe('Step 2 of 4');
    });
    it('does not render cached cooking steps after access is revoked', async () => {
      mocks.recipeQuery.error = { response: { status: 403 } };
      const renderer = await renderScreen();
      expect(renderer.root.findAll(node => node.props.accessibilityLabel === 'Next step')).toHaveLength(0);
    });
  });

  describe('accessibility', () => {
    it('labels the header and navigation controls and reflects the disabled state', async () => {
      const renderer = await renderScreen();

      for (const label of ['Exit cook mode', 'Previous step', 'Next step']) {
        expect(buttonByLabel(renderer, label).props.accessibilityRole).toBe('button');
      }
      expect(buttonByLabel(renderer, 'Previous step').props.disabled).toBe(true);
      expect(buttonByLabel(renderer, 'Previous step').props.accessibilityState).toEqual({ disabled: true });

      await act(async () => buttonByLabel(renderer, 'Exit cook mode').props.onPress());
      expect(mocks.back).toHaveBeenCalledOnce();
      mocks.routes = [];
      await act(async () => buttonByLabel(renderer, 'Exit cook mode').props.onPress());
      expect(mocks.dismissTo).toHaveBeenCalledWith({ pathname: '/recipe/[id]', params: { id: 'recipe-1' } });
    });

    it('enables Previous after the first step and labels the last step action as Finish', async () => {
      mocks.storage.set(STEP_KEY, '3');
      const renderer = await renderScreen();

      expect(stepCounter(renderer)).toBe('Step 4 of 4');
      expect(buttonByLabel(renderer, 'Previous step').props.accessibilityState).toEqual({ disabled: false });
      expect(buttonByLabel(renderer, 'Next step')).toBeUndefined();
      const finish = buttonByLabel(renderer, 'Finish recipe');
      expect(finish.props.accessibilityRole).toBe('button');

      await act(async () => finish.props.onPress());
      const done = buttonByText(renderer, 'Done cooking');
      expect(done.props.accessibilityRole).toBe('button');
    });

    it('switches to ingredients and returns to the same cooking step', async () => {
      const renderer = await renderScreen();
      await act(async () => buttonByLabel(renderer, 'Next step').props.onPress());
      const segment = () => renderer.root.findByType('SegmentedControl' as any);
      expect(segment().props.options.map((option: { label: string }) => option.label)).toEqual(['Steps', 'Ingredients']);
      await act(async () => segment().props.onChange('ingredients'));
      expect(segment().props.value).toBe('ingredients');
      expect(buttonByLabel(renderer, 'Next step')).toBeUndefined();
      await act(async () => segment().props.onChange('steps'));
      expect(stepCounter(renderer)).toBe('Step 2 of 4');
    });
  });

it.each([[2, 1], [1, 1.3], [1.15, 1.15]])('keeps scaled navigation compact and shows the current instruction (%s × %s)', async (fontScale, textScale) => {
  mocks.recipeQuery.data = RECIPE;
  mocks.fontScale = fontScale;
  const r = await renderScreen(textScale);
  try {
    const scroll = r.root.findAllByType('ScrollView' as any)[0];
    expect(textOf(scroll)).toContain(RECIPE.extracted.components[0].steps[0]);
    expect(textOf(scroll)).not.toContain(RECIPE.extracted.components[0].steps[1]);
    const next = buttonByLabel(r, 'Next step');
    expect(JSON.stringify(next.props.style)).not.toContain('100%');
    expect(JSON.stringify(next.props.style)).toContain('paddingVertical":8');
  } finally { mocks.fontScale = 1; await act(async () => r.unmount()); }
});

});

it.each([[1, 17], [1.3, 22]])('scales the header title with the in-app text size (%s → %spt)', async (textScale, size) => {
  mocks.recipeQuery.data = RECIPE;
  const r = await renderScreen(textScale);
  try { expect(mocks.headerTitleStyle?.fontSize).toBe(size); }
  finally { await act(async () => r.unmount()); }
});
