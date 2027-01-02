import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { SegmentedControl as ViewSwitch } from '@/components/chrome/SegmentedControl';
import { offlineRecipes } from '@/lib/offlineRecipes';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { canRetainRecipeOnError, recipeLoadError } from '@/lib/recipeDetailPresentation';
import { useEffect, useState, useRef, useCallback, useMemo, useContext } from 'react';
import {
  Alert,
  Linking,
  StyleSheet,
  View as RNView,
  TouchableOpacity,
  Dimensions,
  useWindowDimensions,
  StatusBar,
  ScrollView,
  Animated,
  AccessibilityInfo,
  Easing,
  Modal,
  Vibration,
  AppState,
  AppStateStatus,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useAuth } from '@clerk/expo';
import { useLocalSearchParams, useNavigation, useRouter, Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { writeCookModeStep } from '@/lib/cookModeProgress';
import Ionicons from '@/components/Icon';

import { View, Text, useColors, TextScaleContext } from '@/components/Themed';
import { useRecipe } from '@/hooks/useRecipes';
import { useTimerSoundPreference, getTimerSoundFile } from '@/hooks/useTimerSound';
import { cancelTimerAlert, cookTimerScope, hasScheduledAlert, useBackgroundTimer } from '@/hooks/useBackgroundTimer';
import { useTimerContext } from '@/contexts/TimerContext';
import { CookTimerStrip } from '@/components/CookTimerStrip';
import { RecipeEquipmentList } from '@/components/RecipeEquipment';
import { HeaderAskButton, headerRightOptions } from '@/components/chrome/HeaderButton';
import { CookStepTimers } from '@/components/CookStepTimers';
import { CookTimerDialog } from '@/components/CookTimerDialog';
import { useScaledServings } from '@/hooks/useScaledServings';
import { usableEquipment } from '@/lib/recipeEquipment';
import { plannedLabel, servingsLabel, unscaledSteps } from '@/lib/servingsNote';
import RecipeChatModal from '@/components/RecipeChatModal';
import { CookIngredientsList } from '@/components/CookIngredientsList';
import { RecipeIngredientGroup } from '@/components/RecipeIngredientGroup';
import { ingredientsByStep, shortList, statesAmount, unmentionedIngredients } from '@/lib/stepIngredients';
import { getIngredientAmount } from '@/lib/recipeTrust';
import { updatedOn } from '@/lib/shortDate';
import { lightHaptic, mediumHaptic, successHaptic, heavyHaptic } from '@/utils/haptics';
import Colors, { brand, fontFamily, layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import type { Ingredient, RecipeComponent } from '@/types/recipe';
import { COOK_MODE_STEP_KEY, useCookModeStepPersistence } from '@/hooks/useCookModeStepPersistence';
import {
  findNewlyCompletedTimers,
  shouldAlertInApp,
  timersForRecipe,
  type AwayWindow,
  type CookTimer,
  type CookTimerState,
  stepTimes,
  timerSlot,
  timerStep,
  timesOneSide,
} from '@/lib/cookModeTimers';


const { width: SCREEN_WIDTH } = Dimensions.get('window');
const SWIPE_THRESHOLD = SCREEN_WIDTH * 0.2;
// Calm: the step crossfades in place, with no slide.
const STEP_TRANSITION_OFFSET = 0;
const STEP_TRANSITION_DURATION = 160;
const STEP_TRANSITION_EASING = Easing.bezier(0.23, 1, 0.32, 1);

async function replayAudio(player: AudioPlayer | null): Promise<void> {
  if (!player) return;
  await player.seekTo(0);
  player.play();
}

/** Back and Next stay on screen, so they keep to one line and leave the room to the step. */
const ONE_LINE = { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.6, maxFontSizeMultiplier: PINNED_TEXT_SCALE } as const;

/** A short step is read from across the kitchen; a long one still has to fit. */
function stepTextSize(step: string, largeText: boolean): { fontSize: number; lineHeight: number } {
  if (largeText || step.length > 180) return { fontSize: 24, lineHeight: 32 };
  return step.length > 90 ? { fontSize: 26, lineHeight: 34 } : { fontSize: 30, lineHeight: 38 };
}

/** Above this many steps the marks get too thin to count, so they join into one bar. */
const MAX_STEP_MARKS = 20;

/** Where "Back to Egg Rice" goes. Anything that isn't what this screen wrote is nowhere. */
function cameFrom(param: string | undefined): { title?: unknown; params: { id: string } & Record<string, string | undefined> } | null {
  try {
    const from = JSON.parse(param ?? 'null');
    return typeof from?.params?.id === 'string' ? from : null;
  } catch { return null; }
}

interface CookingStep {
  step: string;
  /** The ingredients listed with this step's part of the recipe. */
  ingredients: Ingredient[];
  componentName: string | null;
  stepNumber: number;
  totalSteps: number;
}

export default function CookModeScreen() {
  const generation = useRecipeOwnerGeneration();
  const { id } = useLocalSearchParams<{ id: string }>();
  // Keep the screen awake, without a gap when switching between two recipes.
  useEffect(() => {
    activateKeepAwakeAsync('cook-mode');
    return () => {
      deactivateKeepAwake('cook-mode');
    };
  }, []);
  // Another recipe starts from a fresh screen, not this one's step, view or dialogs.
  return <CookModeScreenContent key={`${generation}:${id}`} generation={generation} />;
}

function CookModeScreenContent({ generation }: { generation: string }) {
  const { id, scaleFactor: scaleFactorParam, servings: servingsParam, planned: plannedParam, from: fromParam } = useLocalSearchParams<{ 
    id: string; 
    scaleFactor?: string;
    servings?: string;
    /** Opened from a planned meal; `servings` is what it was planned for. */
    planned?: string;
    /** The recipe that was being cooked when a tap on this one's timer came here. */
    from?: string;
  }>();
  const router = useRouter();
  const navigation = useNavigation();
  const { fontScale, width } = useWindowDimensions();
  // The in-app text size scales the header title like the root stack does (17 → 22 at Extra Large).
  const appTextScale = useContext(TextScaleContext);
  const largeText = fontScale * appTextScale >= 1.3;
  const colors = useColors();
  const cook = colors;
  const appearance = colors.dark ? 'dark' : 'light';
  const styles = useMemo(() => createStyles(cook), [cook]);
  const insets = useSafeAreaInsets();
  
  const { data: recipe, isLoading, isFetching, refetch, error, offlineSavedAt, usingOffline } = useRecipe(id);
  
  // Parse scaling params
  const scaleFactor = scaleFactorParam ? parseFloat(scaleFactorParam) : 1;
  const currentServings = servingsParam ? parseInt(servingsParam, 10) : null;
  const displayedServings = currentServings ?? recipe?.extracted?.servings;
  const isScaled = scaleFactor !== 1 && currentServings !== null;
  const isPlanned = plannedParam === '1' && currentServings !== null;
  const { resetServings } = useScaledServings(id, recipe?.extracted?.servings ?? 1);
  
  const [stepIndex, setCurrentStepIndex] = useState(0);
  const [showComplete, setShowComplete] = useState(false);
  const [view, setView] = useState<'steps' | 'ingredients' | 'equipment'>('steps');
  const [showChat, setShowChat] = useState(false);
  const { isSignedIn } = useAuth();
  /** The timer being set by hand, by its key, and the time the step says for it. */
  const [settingTimer, setSettingTimer] = useState<{ key: number; seconds?: number } | null>(null);
  /** The step a tap on another step's timer came from, offered until they're back on it. */
  const [cameFromStep, setCameFromStep] = useState<number | null>(null);
  const [gestureX, setGestureX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  
  // A step can end exactly above Back and Next with its timer or ingredients out of sight, so say there's more.
  const stepScroll = useRef<ScrollView>(null);
  const slideAnim = useRef(new Animated.Value(0)).current;
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const reduceMotionRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    // A change event is newer than the initial lookup; never let the lookup overwrite it.
    let changedSinceLookup = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted && !changedSinceLookup) reduceMotionRef.current = enabled;
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      changedSinceLookup = true;
      reduceMotionRef.current = enabled;
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  const soundRef = useRef<AudioPlayer | null>(null);
  
  // Timer sound preference
  const { soundPreference } = useTimerSoundPreference();
  
  // Text size preference
  const scaleFontSize = (size: number) => size; // Shared Text applies the app preference.
  
  // Background timer notifications
  const {
    hasPermission,
    retryFailedAlerts,
    hasAlertFailure,
    alertStatus,
    scheduleTimerNotification,
    cancelTimerNotification,
    cancelAllTimerNotifications,
    pauseTimerNotification,
    resumeTimerNotification,
    hasScheduledNotification,
  } = useBackgroundTimer(cookTimerScope(generation, id), id, recipe?.extracted?.title);
  useEffect(() => offlineRecipes.onRetire(() => { void cancelAllTimerNotifications(); }), [cancelAllTimerNotifications]);
  
  // Track app state for syncing timers
  const appState = useRef<AppStateStatus>(AppState.currentState);
  
  // Timers live above this screen, so they survive leaving cook mode and closing the app.
  const { timers, isInCookMode, setTimer, removeTimer } = useTimerContext();
  const activeTimers = useMemo(() => timersForRecipe(timers, id), [timers, id]);

  // Get all steps from recipe - memoized to prevent recreating on every render
  const steps = useMemo((): CookingStep[] => {
    if (!recipe?.extracted) return [];
    
    const { components, steps: legacySteps } = recipe.extracted;
    const allSteps: CookingStep[] = [];
    let stepCounter = 0;

    if (components && components.length > 0) {
      // Some recipes list every ingredient in one part and every step in another.
      const everyIngredient = components.flatMap((c) => c.ingredients ?? []);
      components.forEach((component: RecipeComponent) => {
        component.steps?.forEach((step: string) => {
          stepCounter++;
          allSteps.push({
            step,
            ingredients: component.ingredients?.length ? component.ingredients : everyIngredient,
            componentName: components.length > 1 ? component.name : null,
            stepNumber: stepCounter,
            totalSteps: 0,
          });
        });
      });
    } else if (legacySteps && legacySteps.length > 0) {
      legacySteps.forEach((step: string, index: number) => {
        allSteps.push({
          step,
          ingredients: recipe.extracted.ingredients ?? [],
          componentName: null,
          stepNumber: index + 1,
          totalSteps: 0,
        });
      });
    }

    allSteps.forEach(s => {
      s.totalSteps = allSteps.length;
    });

    return allSteps;
  }, [recipe]);
  // Stay on a real step if the recipe was edited to fewer steps while this screen was open.
  const currentStepIndex = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const currentStep = steps[currentStepIndex];
  const nextStep = steps[currentStepIndex + 1];
  // Each step scrolls on its own and starts at its top, which no scroll event says.
  const stepSpace = useMemo(() => ({ view: 0, content: 0, y: 0 }), [currentStepIndex, view]);
  // Remembered with the step it was measured on, so the next one never starts with this one's answer.
  const [longStep, setLongStep] = useState<typeof stepSpace | null>(null);
  const moreBelow = longStep === stepSpace;
  const measureStep = (change: Partial<typeof stepSpace>) => {
    const { view: height, content, y } = Object.assign(stepSpace, change);
    if (!height || !content) return;
    // The empty space a step ends with isn't more to read: the scroll's own, the last block's margin, and a timer's line with no words on it.
    const lastTimer = stepTimers[detectedTimes.length === 1 ? 0 : detectedTimes.length];
    // Bigger text drops that line under Add timer (CookStepTimers).
    const emptyLine = (detectedTimes.length === 1 || fontScale * appTextScale < 1.15) && forThisStep.length === 0 && !oneSide && !lastTimer?.remaining ? 20 : 0;
    setLongStep(content - height - y > (largeText ? 4 : 16) + spacing.md + emptyLine + 8 ? stepSpace : null);
  };
  const stepIngredients = useMemo(() => ingredientsByStep(steps, () => true), [steps]);
  const forThisStep = stepIngredients[currentStepIndex] ?? [];
  const allIngredients = useMemo((): Ingredient[] => recipe?.extracted?.components?.length
    ? recipe.extracted.components.flatMap(({ ingredients }) => ingredients ?? []) : recipe?.extracted?.ingredients ?? [], [recipe]);
  const unmentioned = useMemo(() => unmentionedIngredients(steps, steps.length ? allIngredients : []), [steps, allIngredients]);
  const detectedTimes = useMemo(() => currentStep ? stepTimes(currentStep.step).slice(0, 3) : [], [currentStep]);
  const equipment = usableEquipment(recipe?.extracted?.equipment);
  // One for each time the step says, and one set by hand where the step says none or several.
  const stepSlots = detectedTimes.length === 1 ? 1 : detectedTimes.length + 1;
  const stepTimers = Array.from({ length: stepSlots }, (_, slot) => activeTimers.get(timerSlot(currentStepIndex, slot)));
  useEffect(() => { if (cameFromStep === currentStepIndex) setCameFromStep(null); }, [cameFromStep, currentStepIndex]);
  const isLastStep = currentStepIndex === steps.length - 1;

  // "To taste" has no amount to say anything about.
  const measured = forThisStep.filter(({ ingredient }) => /[\d⅛¼⅓⅜½⅝⅔¾⅞]/.test(getIngredientAmount(ingredient).quantity ?? ''));
  const allTotals = measured.length > 0 && measured.every(({ isTotal }) => isTotal);
  const totalOf = currentStep?.componentName && currentStep.ingredients.length < allIngredients.length ? `all of ${currentStep.componentName}` : 'the whole recipe';

  const putTimer = (stepIndex: number, state: CookTimerState) => {
    if (!id) return;
    setTimer({
      recipeId: id,
      recipeTitle: recipe?.extracted?.title || 'Recipe',
      stepIndex,
      stepText: steps[timerStep(stepIndex)]?.step || 'Timer complete!',
      sound: soundPreference,
      scaleFactor: scaleFactor !== 1 ? scaleFactor : undefined,
      servings: currentServings ?? undefined,
      planned: isPlanned || undefined,
      ...state,
    });
  };

  // Restore the saved step once steps are known; saving waits for the restore
  // so a cold open cannot overwrite saved progress with step 0.
  useCookModeStepPersistence(id, steps.length, currentStepIndex, setCurrentStepIndex);

  // Clear saved step when recipe is completed
  const clearSavedStep = useCallback(async () => {
    if (!id) return;
    try {
      await writeCookModeStep(id, null, generation);
    } catch (error) {
      console.warn('Failed to clear saved cook mode step:', error);
    }
  }, [id, generation]);

  // Load completion sound based on preference
  useEffect(() => {
    const loadSound = async () => {
      // Unload previous sound if any
      if (soundRef.current) {
        soundRef.current.remove();
        soundRef.current = null;
      }
      
      // Get sound file based on preference
      const soundFile = getTimerSoundFile(soundPreference);
      if (!soundFile) return; // 'none' preference
      
      try {
        const sound = createAudioPlayer(soundFile);
        soundRef.current = sound;
      } catch (e) {
        if (__DEV__) console.log('Timer sound not available');
      }
    };
    loadSound();
    
    return () => {
      soundRef.current?.remove();
    };
  }, [soundPreference]);

  // Track when the app was away so timers that finished in the background
  // (and already alerted through their scheduled notification) don't alert again.
  const awayWindowRef = useRef<AwayWindow>({ leftAt: null, returnedAt: null });

  // Handle app state changes - sync timers when coming back from background
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      const wasAway = appState.current.match(/inactive|background/);
      if (!wasAway && nextAppState.match(/inactive|background/)) {
        awayWindowRef.current = { leftAt: Date.now(), returnedAt: null };
      } else if (wasAway && nextAppState === 'active') {
        awayWindowRef.current = { ...awayWindowRef.current, returnedAt: Date.now() };
      }
      appState.current = nextAppState;
    });

    return () => {
      subscription.remove();
    };
  }, []);

  // Alert once per finished timer, whichever step or recipe it belongs to.
  const previousTimersRef = useRef(timers);
  useEffect(() => {
    const previous = previousTimersRef.current;
    previousTimersRef.current = timers;
    const completed = findNewlyCompletedTimers(previous, timers).map((key) => timers.get(key)!);
    // With another screen on top (a shared link opening Import), CookTimerDoneNotice speaks instead.
    if (completed.length === 0 || !isInCookMode) return;
    if (!shouldAlertInApp(completed, awayWindowRef.current, (stepIndex, timer) => (timer.recipeId === id
      ? hasScheduledNotification(stepIndex)
      : hasScheduledAlert(cookTimerScope(generation, timer.recipeId), stepIndex)))) return;
    heavyHaptic();
    Vibration.vibrate([0, 500, 200, 500, 200, 500]);
    replayAudio(soundRef.current).catch(() => {});
  }, [timers, isInCookMode, id, generation, hasScheduledNotification]);

  // Step changes swap content immediately (so rapid taps never queue up),
  // then settle in with a short offset + fade. Reduce Motion drops the offset.
  const animateTransition = (direction: 'next' | 'prev', callback: () => void) => {
    slideAnim.stopAnimation();
    fadeAnim.stopAnimation();
    callback();
    slideAnim.setValue(
      reduceMotionRef.current ? 0 : direction === 'next' ? STEP_TRANSITION_OFFSET : -STEP_TRANSITION_OFFSET,
    );
    fadeAnim.setValue(0);
    Animated.parallel([
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: STEP_TRANSITION_DURATION,
        easing: STEP_TRANSITION_EASING,
        useNativeDriver: true,
      }),
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: STEP_TRANSITION_DURATION,
        easing: STEP_TRANSITION_EASING,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const goToNextStep = useCallback(() => {
    if (currentStepIndex < steps.length - 1) {
      lightHaptic();
      animateTransition('next', () => {
        setCurrentStepIndex(Math.min(currentStepIndex + 1, steps.length - 1));
      });
    } else if (currentStepIndex === steps.length - 1) {
      // Show completion screen
      successHaptic();
      setShowComplete(true);
    }
  }, [currentStepIndex, steps.length]);

  const goToPrevStep = useCallback(() => {
    if (currentStepIndex > 0) {
      lightHaptic();
      animateTransition('prev', () => {
        setCurrentStepIndex(Math.max(currentStepIndex - 1, 0));
      });
    }
  }, [currentStepIndex]);

  // Swipe handlers
  const handleTouchStart = (e: any) => {
    setGestureX(e.nativeEvent.pageX);
    setIsSwiping(true);
  };

  const handleTouchEnd = (e: any) => {
    if (!isSwiping) return;
    setIsSwiping(false);
    
    const dx = e.nativeEvent.pageX - gestureX;
    
    if (dx < -SWIPE_THRESHOLD && currentStepIndex < steps.length - 1) {
      goToNextStep();
    } else if (dx > SWIPE_THRESHOLD && currentStepIndex > 0) {
      goToPrevStep();
    }
  };

  // Timer controls, each with its own alert while the app is away.
  const startTimer = async (key: number, totalSeconds: number) => {
    if (totalSeconds <= 0) return;
    mediumHaptic();
    const endTime = Date.now() + (totalSeconds * 1000);
    putTimer(key, { remaining: totalSeconds, total: totalSeconds, isPaused: false, endTime });
    setSettingTimer(null);
    await scheduleTimerNotification(key, totalSeconds, steps[timerStep(key)]?.step || 'Timer complete!', soundPreference, endTime);
  };

  const togglePauseTimer = async (timer: CookTimer) => {
    if (timer.remaining <= 0) return;
    lightHaptic();
    if (!timer.isPaused) {
      // The time left stays as it is, and counts on from there.
      setTimer({ ...timer, isPaused: true });
      await pauseTimerNotification(timer.stepIndex);
      return;
    }
    const newEndTime = Date.now() + (timer.remaining * 1000);
    setTimer({ ...timer, isPaused: false, endTime: newEndTime });
    await resumeTimerNotification(timer.stepIndex, timer.remaining, timer.stepText, soundPreference, newEndTime);
  };

  const stopTimer = async (timer: CookTimer) => {
    lightHaptic();
    if (id) removeTimer(id, timer.stepIndex);
    await cancelTimerNotification(timer.stepIndex);
  };

  const putAway = (timer: CookTimer) => {
    removeTimer(timer.recipeId, timer.stepIndex);
    void cancelTimerAlert(cookTimerScope(generation, timer.recipeId), timer.stepIndex);
  };

  const openTimer = (timer: CookTimer) => {
    lightHaptic();
    const step = timerStep(timer.stepIndex);
    if (timer.recipeId === id) {
      // Hopping between timers keeps the step they were cooking, not the last one they looked at.
      if (step !== currentStepIndex) setCameFromStep(from => from ?? currentStepIndex);
      setView('steps');
      if (step < steps.length) setCurrentStepIndex(step);
      return;
    }
    // The new screen reads its place from here, after this write.
    void writeCookModeStep(timer.recipeId, String(step), generation).catch(() => undefined);
    router.replace({ pathname: '/cook-mode/[id]', params: {
      id: timer.recipeId,
      ...(timer.scaleFactor !== undefined && { scaleFactor: String(timer.scaleFactor) }),
      ...(timer.servings !== undefined && { servings: String(timer.servings) }),
      ...(timer.planned && { planned: '1' }),
      from: JSON.stringify({ title: recipe?.extracted?.title, params: { id, scaleFactor: scaleFactorParam, servings: servingsParam, planned: plannedParam } }),
    } });
  };

  const from = useMemo(() => cameFrom(fromParam), [fromParam]);
  const goBackTo = cameFromStep !== null && cameFromStep !== currentStepIndex ? { label: `Back to step ${cameFromStep + 1}`, onPress: () => {
    lightHaptic();
    setView('steps');
    setCurrentStepIndex(Math.min(cameFromStep, steps.length - 1));
    setCameFromStep(null);
  } } : from ? { label: typeof from.title === 'string' && from.title.trim() ? `Back to ${from.title.trim()}` : 'Go back', onPress: () => {
    lightHaptic();
    router.replace({ pathname: '/cook-mode/[id]', params: from.params });
  } } : undefined;

  /** To this recipe's page, also when another recipe's timer opened Cook Mode and that recipe is the one underneath. */
  const leave = (addNote = false) => {
    const routes = navigation.getState()?.routes, under = routes?.[routes.length - 2];
    const isUnder = under?.name === 'recipe/[id]' && (under.params as { id?: string } | undefined)?.id === id;
    if (isUnder && !addNote) router.back();
    else router.dismissTo({ pathname: '/recipe/[id]', params: { id, ...(isPlanned && { planned: servingsParam }), ...(addNote && { note: 'add' }) } });
  };

  const handleClose = () => {
    lightHaptic();
    leave();
  };

  const handleFinish = (addNote = false) => {
    successHaptic();
    clearSavedStep(); // Clear progress when recipe is completed
    // A timer still counting keeps going, with its alert, in the floating pill. Finished and paused ones go.
    activeTimers.forEach(timer => {
      if (timer.isPaused || timer.remaining === 0) putAway(timer);
    });
    setShowComplete(false);
    leave(addNote);
  };

  /** The recipe's own amounts again, here and on its page. */
  const backToRecipeServings = () => {
    lightHaptic();
    void resetServings();
    router.setParams({ scaleFactor: undefined, servings: undefined, planned: undefined });
  };

  if (isLoading) {
    return (
      <View style={styles.container}>
        <Stack.Screen options={{ headerShown: true, title: recipe?.extracted.title || 'Cook', headerShadowVisible: false,
        headerTitleStyle: { fontFamily: fontFamily.recipeTitle, fontSize: Math.round(17 * appTextScale), color: cook.text },
        headerLeft: () => <TouchableOpacity onPress={handleClose} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Exit cook mode"><Ionicons name="close" size={24} color={cook.text} /></TouchableOpacity> }} />
        <StatusBar barStyle={appearance === 'dark' ? 'light-content' : 'dark-content'} />
        <RNView style={styles.loadingContainer}>
          <Ionicons name="restaurant-outline" size={48} color={cook.actionText} />
          <Text style={styles.loadingText}>Preparing your recipe...</Text>
        </RNView>
      </View>
    );
  }

  if ((error && !canRetainRecipeOnError(error)) || !recipe || steps.length === 0) {
    const noSteps = Boolean(recipe) && !(error && !canRetainRecipeOnError(error)), problem = recipeLoadError(error), canRetry = !noSteps && problem.canRetry;
    return (
      <View style={styles.container}>
        <Stack.Screen options={{ headerShown: true, title: recipe?.extracted.title || 'Cook', headerShadowVisible: false,
        headerTitleStyle: { fontFamily: fontFamily.recipeTitle, fontSize: Math.round(17 * appTextScale), color: cook.text },
        headerLeft: () => <TouchableOpacity onPress={handleClose} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Exit cook mode"><Ionicons name="close" size={24} color={cook.text} /></TouchableOpacity> }} />
        <StatusBar barStyle={appearance === 'dark' ? 'light-content' : 'dark-content'} />
        <RNView style={styles.errorContainer}>
          <Ionicons name="alert-circle-outline" size={64} color={cook.actionText} />
          <Text style={styles.errorText}>
            {noSteps ? 'This recipe doesn’t have any steps yet.' : `${problem.title}. ${problem.message}`}
          </Text>
          {canRetry && <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: isFetching, busy: isFetching }} disabled={isFetching} onPress={() => { void refetch(); }} style={styles.closeErrorButton}>
            <Text style={styles.closeErrorText}>{isFetching ? 'Trying…' : 'Try again'}</Text>
          </TouchableOpacity>}
          <TouchableOpacity accessibilityRole="button" onPress={handleClose} style={canRetry ? styles.quietErrorButton : styles.closeErrorButton}>
            <Text style={canRetry ? styles.quietErrorText : styles.closeErrorText}>Go back</Text>
          </TouchableOpacity>
        </RNView>
      </View>
    );
  }

  const countingTimers = [...activeTimers.values()].filter(timer => !timer.isPaused && timer.remaining > 0).length;
  const marks = steps.length <= MAX_STEP_MARKS ? steps.length : 1;
  /** What the recipe makes as written, when the amounts on screen are for something else. */
  const scaledFrom = isScaled && recipe.extracted.servings ? recipe.extracted.servings : null;

  // The card's margins and padding, and never wider than it grows.
  const completeWidth = Math.min(width - 40, 400) - 40;
  const oneSide = timesOneSide(currentStep.step);
  const stepTimerRows = <CookStepTimers times={detectedTimes} timers={stepTimers}
    hint={oneSide ? 'Times one side. Restart it when you turn.' : undefined}
    statusOf={timer => [
      timer.isPaused ? 'Clock paused' : oneSide && timer.total === detectedTimes[0]?.seconds ? 'Times one side' : 'Clock running',
      timer.isPaused ? 'Alert paused' : alertStatus(timer.stepIndex) === 'scheduling' ? 'Setting up alert…' : hasPermission !== false && hasScheduledNotification(timer.stepIndex) ? 'Alert scheduled' : 'No alert scheduled',
    ].join(' · ')}
    onStart={(slot, seconds) => { void startTimer(timerSlot(currentStepIndex, slot), seconds); }}
    onOther={(slot, seconds) => setSettingTimer({ key: timerSlot(currentStepIndex, slot), seconds })}
    onPause={timer => { void togglePauseTimer(timer); }}
    onRestart={timer => { void startTimer(timer.stepIndex, timer.total); }}
    onStop={timer => { void stopTimer(timer); }} />;

  // The step on screen shows its own timer; every other one stays in view here.
  const otherTimers = [...timers.values()].filter(timer => view !== 'steps' || timer.recipeId !== id || !stepTimers.includes(timer));
  const timerStrip = <CookTimerStrip recipeId={id} onOpen={openTimer} back={goBackTo}
    onDismiss={timer => { lightHaptic(); putAway(timer); }} timers={otherTimers} />;

  // Sits above Back and Next, which stay pinned to the bottom when it appears after a timer starts (UI-07).
  const alertsRow = (view === 'steps' || activeTimers.size > 0) && (hasPermission === false || hasAlertFailure) && (
    <RNView style={{ paddingHorizontal: 16, paddingBottom: 4, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
      <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={{ color: cook.textMuted, fontSize: 13, lineHeight: 18 }} accessibilityLabel="Alerts are off outside the app" accessibilityLiveRegion="polite">{largeText ? 'Alerts are off ·' : 'Alerts are off outside the app ·'}</Text>
      {hasPermission !== true ? <TouchableOpacity onPress={() => { void Linking.openSettings().catch(() => Alert.alert('Could not open Settings', 'Open your device Settings to allow notifications for Håfa Recipes.')); }} accessibilityRole="button" accessibilityLabel="Open notification settings" style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={{ color: cook.actionText, fontSize: 13, lineHeight: 18 }}>Open Settings</Text>
      </TouchableOpacity> : <TouchableOpacity onPress={() => { void retryFailedAlerts(); }} accessibilityRole="button" accessibilityLabel="Retry alert" style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={{ color: cook.actionText, fontSize: 13, lineHeight: 18 }}>Retry alert</Text>
      </TouchableOpacity>}
    </RNView>
  );

  const moreBelowButton = (style: StyleProp<ViewStyle>) => moreBelow && <TouchableOpacity onPress={() => stepScroll.current?.scrollTo({ y: stepSpace.y + stepSpace.view * 0.8, animated: !reduceMotionRef.current })}
    style={style} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={styles.servingsResetText}>More below</Text>
    <Ionicons name="chevron-down" size={20} color={cook.actionText} />
  </TouchableOpacity>;

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: true, title: recipe?.extracted.title || 'Cook', headerShadowVisible: false,
        headerTitleStyle: { fontFamily: fontFamily.recipeTitle, fontSize: Math.round(17 * appTextScale), color: cook.text },
        headerLeft: () => <TouchableOpacity onPress={handleClose} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Exit cook mode"><Ionicons name="close" size={24} color={cook.text} /></TouchableOpacity>,
        ...headerRightOptions(() => isSignedIn ? <HeaderAskButton onPress={() => { lightHaptic(); setShowChat(true); }}
          accessibilityLabel={`Ask Håfa about step ${currentStepIndex + 1}`} accessibilityHint="Opens chat. Your step and timers stay where they are." /> : <></>) }} />
      <StatusBar barStyle={appearance === 'dark' ? 'light-content' : 'dark-content'} />

      {(usingOffline || error) && <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} accessibilityRole="alert" style={{ color: cook.text, padding: 12 }}>
        {['Offline copy', updatedOn(offlineSavedAt)].filter(Boolean).join(' · ')}. Changes may be missing.
      </Text>}
      <RNView style={{ marginHorizontal: layout.margin, marginVertical: largeText ? 4 : 12 }}>
        <ViewSwitch accessibilityLabel="Cook mode view" value={view} onChange={setView}
          options={[{ value: 'steps', label: 'Steps' }, { value: 'ingredients', label: 'Ingredients' },
            ...(equipment.length > 0 ? [{ value: 'equipment' as const, label: 'Equipment' }] : [])]} />
      </RNView>
      {view !== 'steps' ? <>
        {view === 'ingredients' ? <>
        {displayedServings != null && <RNView style={styles.servingsRow}>
          <Text style={styles.servingsText}>{isPlanned ? plannedLabel(currentServings!, recipe.extracted.servings) : servingsLabel(displayedServings, scaledFrom)}</Text>
          {scaledFrom && <TouchableOpacity onPress={backToRecipeServings} style={styles.servingsReset} accessibilityRole="button"
            accessibilityLabel={`Go back to ${scaledFrom} servings`}>
            <Text style={styles.servingsResetText}>{`Back to ${scaledFrom}`}</Text>
          </TouchableOpacity>}
        </RNView>}
        <CookIngredientsList ingredients={allIngredients} components={recipe.extracted.components} scaleFactor={scaleFactor} isScaled={isScaled}
        warningColor={colors.warning} scaleFontSize={scaleFontSize}
        footnote={unmentioned.length > 0 ? `The steps don’t mention ${shortList(unmentioned, 'or')}.` : undefined} /></> : <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: layout.margin, paddingVertical: 16 }}>
          <RecipeEquipmentList equipment={equipment} />
        </ScrollView>}
        {(otherTimers.length > 0 || goBackTo || alertsRow) && <RNView style={{ paddingBottom: insets.bottom }}>{timerStrip}{alertsRow}</RNView>}</> : <>
      {/* Step Counter & Progress */}
      <RNView style={[styles.progressSection, largeText && { paddingBottom: 4 }]}>
        <Text style={[styles.stepCounter, largeText && { marginBottom: 4 }]}>
          Step {currentStepIndex + 1} <Text style={styles.stepCounterMuted}>of {steps.length}</Text>
        </Text>
        <RNView style={styles.progressContainer} nativeID="cook-progress">
          {marks > 1 ? steps.map((step, index) => (
            <RNView key={step.stepNumber} style={[styles.progressMark, index <= currentStepIndex && styles.progressMarkDone]} />
          )) : <RNView style={styles.progressMark}>
            <RNView style={[styles.progressBar, { width: `${((currentStepIndex + 1) / steps.length) * 100}%` }]} />
          </RNView>}
        </RNView>
      </RNView>

      {/* Main Content */}
      <Animated.View
        style={[
          styles.stepContainer,
          {
            transform: [{ translateX: slideAnim }],
            opacity: fadeAnim,
          },
        ]}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {/* Component Name Badge */}
        {currentStep?.componentName && (
          <RNView style={styles.componentBadge}>
            <Text style={styles.componentName}>{currentStep.componentName}</Text>
          </RNView>
        )}

        {/* Step Text */}
        <ScrollView key={currentStepIndex} ref={stepScroll}
          onLayout={({ nativeEvent }) => measureStep({ view: nativeEvent.layout.height })}
          onContentSizeChange={(_width, content) => measureStep({ content })}
          onScroll={({ nativeEvent }) => measureStep({ y: nativeEvent.contentOffset.y })} scrollEventThrottle={64}
          style={styles.stepScrollView}
          contentContainerStyle={[styles.stepScrollContent, largeText && { paddingVertical: 4 }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Before anything is hot: what to get out, one tap from the whole list. */}
          {currentStepIndex === 0 && equipment.length > 0 && <TouchableOpacity onPress={() => setView('equipment')} style={styles.getOut}
            accessibilityRole="button" accessibilityLabel={`Get out: ${equipment.join(', ')}`} accessibilityHint="Shows the equipment list">
            <Text style={styles.getOutText} numberOfLines={2}><Text style={styles.nextStepLabel}>Get out  </Text>{equipment.join(', ')}</Text>
            <Ionicons name="chevron-forward" size={18} color={cook.textMuted} />
          </TouchableOpacity>}
          {/* A list beside each step looks complete, so what no step names is said once, before cooking starts. */}
          {currentStepIndex === 0 && unmentioned.length > 0 && <Text style={styles.alsoIn}>
            <Text style={styles.nextStepLabel}>Also in this recipe  </Text>{shortList(unmentioned)}
          </Text>}
          <Text style={[styles.stepText, stepTextSize(currentStep.step, largeText)]}>
            {currentStep.step}
          </Text>
          {/* The list under the step is scaled and the sentence isn't, so both numbers are on screen together. */}
          {scaledFrom && statesAmount(currentStep.step) && <Text style={styles.stepServings}>{unscaledSteps(scaledFrom, 'this step', currentServings, isPlanned)}</Text>}

          {stepTimerRows}
          {forThisStep.length > 0 && <RecipeIngredientGroup title="For this step" ingredients={forThisStep.map(({ ingredient }) => ingredient)}
            scaleFactor={scaleFactor} isScaled={isScaled} scaleFontSize={scaleFontSize}
            caption={allTotals ? `${measured.length > 1 ? 'Amounts are' : 'Amount is'} for ${totalOf}` : undefined}
            remark={(index) => (allTotals || !forThisStep[index].isTotal || !measured.includes(forThisStep[index]) ? undefined : `For ${totalOf}`)} />}
        </ScrollView>
      </Animated.View>

      {(largeText || !nextStep) && moreBelowButton(styles.moreBelow)}
      {timerStrip}
      {alertsRow}
      {/* Until the step is read to its end, its next part matters more than the next step, so it takes this line's place. */}
      {!largeText && nextStep && <RNView style={styles.nextStepSpace}>
        <Text style={[styles.nextStep, moreBelow && styles.unseen]} numberOfLines={2} accessibilityLabel={`Next: ${nextStep.step}`}>
          <Text style={[styles.nextStepLabel, moreBelow && styles.unseen]}>Next  </Text>{nextStep.step}
        </Text>
        {moreBelowButton([styles.moreBelow, styles.moreBelowOverNext])}
      </RNView>}
      {/* Navigation */}
      <RNView style={[styles.navigation, largeText && { paddingTop: 4 }, { paddingBottom: insets.bottom + spacing.sm }]}>
        <TouchableOpacity
          onPress={goToPrevStep}
          style={[styles.navButton, largeText && { paddingVertical: 8, paddingHorizontal: 8 }, currentStepIndex === 0 && styles.navButtonDisabled]}
          disabled={currentStepIndex === 0}
          accessibilityRole="button"
          accessibilityLabel="Previous step"
          accessibilityState={{ disabled: currentStepIndex === 0 }}
        >
          {!largeText && <Ionicons name="chevron-back" size={28} color={currentStepIndex === 0 ? cook.textMuted : cook.text} />}
          <Text {...ONE_LINE} style={[styles.navButtonText, currentStepIndex === 0 && styles.navButtonTextDisabled]}>
            Back
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={goToNextStep}
          style={[styles.navButton, styles.navButtonNext, largeText && { paddingVertical: 8, paddingHorizontal: 8 }]}
          accessibilityRole="button"
          accessibilityLabel={isLastStep ? 'Finish recipe' : 'Next step'}
        >
          <Text {...ONE_LINE} style={[styles.navButtonText, { color: cook.onTint }]}>
            {isLastStep ? 'Finish' : 'Next'}
          </Text>
          {!largeText && <Ionicons
            name={isLastStep ? "checkmark" : "chevron-forward"} 
            size={28} 
            color={cook.onTint} 
          />}
        </TouchableOpacity>
      </RNView>

      </>}

      {/* Over Cook Mode, so closing it is back at the same step with the same timers. */}
      {isSignedIn && <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} recipe={recipe}
        cooking={{ step: currentStepIndex + 1, total: steps.length, text: currentStep.step,
        }} servings={scaledFrom ? { making: currentServings!, written: scaledFrom } : undefined}
        timers={<CookTimerStrip recipeId={id} timers={[...timers.values()]} onOpen={timer => { setShowChat(false); openTimer(timer); }}
          onDismiss={timer => { lightHaptic(); putAway(timer); }} />} />}

      {/* Completion Modal */}
      <Modal
        visible={showComplete}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setShowComplete(false)}
      >
        <RNView style={styles.modalOverlay}>
          <RNView accessibilityViewIsModal style={[styles.completeCard, { marginTop: insets.top + spacing.sm, marginBottom: insets.bottom + spacing.sm }]}>
            <ScrollView contentContainerStyle={styles.completeContent} bounces={false}>
            <Ionicons
              name="checkmark-circle"
              size={64}
              color={cook.actionText}
              style={styles.completeIcon}
            />
            <Text accessibilityRole="header" fitWidth={completeWidth} style={styles.completeTitle}>Recipe complete!</Text>
            <Text fitWidth={completeWidth} style={styles.completeSubtitle}>{recipe.extracted.title}</Text>
            <Text style={styles.completeMessage}>
              Great job! You’ve finished every step.{countingTimers > 0 ? ` ${countingTimers === 1 ? '1 timer is' : `${countingTimers} timers are`} still running.` : ''}
            </Text>
            <TouchableOpacity onPress={() => handleFinish()} style={styles.completeButton} accessibilityRole="button">
              <Text fitWidth={completeWidth - spacing.lg * 2} style={styles.completeButtonText}>Done cooking</Text>
            </TouchableOpacity>
            {isSignedIn && <TouchableOpacity onPress={() => handleFinish(true)} style={styles.completeSecond} accessibilityRole="button"
              accessibilityHint="Ends cooking and opens your private note on this recipe">
              <Ionicons name="pencil-outline" size={20} color={cook.actionText} />
              <Text style={styles.completeSecondText}>Add a note</Text>
            </TouchableOpacity>}
            <TouchableOpacity onPress={() => setShowComplete(false)} style={styles.completeSecond} accessibilityRole="button">
              <Text style={[styles.completeSecondText, { color: cook.textSecondary }]}>Back to the last step</Text>
            </TouchableOpacity>
            </ScrollView>
          </RNView>
        </RNView>
      </Modal>

      <CookTimerDialog visible={settingTimer !== null} seconds={settingTimer?.seconds} onClose={() => setSettingTimer(null)}
        // It still takes taps while it fades out.
        onStart={seconds => { if (settingTimer) void startTimer(settingTimer.key, seconds); }} />
    </View>
  );
}

const createStyles = (cook: ReturnType<typeof useColors>) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: cook.background,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.lg,
  },
  loadingText: {
    color: cook.textSecondary,
    fontSize: fontSize.lg,
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
    gap: spacing.lg,
  },
  errorText: {
    color: cook.textSecondary,
    fontSize: fontSize.lg,
    textAlign: 'center',
  },
  closeErrorButton: {
    backgroundColor: cook.tint,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radius.full,
  },
  closeErrorText: {
    color: cook.onTint,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  quietErrorButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.xl },
  quietErrorText: { color: cook.actionText, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  headerButton: {
    width: 44,
    height: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 22,
  },
  progressSection: {
    paddingHorizontal: layout.margin,
    paddingBottom: spacing.md,
  },
  stepCounter: {
    color: cook.text,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
    textAlign: 'left',
  },
  stepCounterMuted: {
    color: cook.textMuted,
    fontWeight: fontWeight.normal,
  },
  progressContainer: {
    flexDirection: 'row',
    gap: 4,
  },
  progressMark: {
    flex: 1,
    height: 4,
    backgroundColor: cook.border,
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressMarkDone: {
    backgroundColor: cook.actionText,
  },
  progressBar: {
    height: '100%',
    backgroundColor: cook.actionText,
    borderRadius: 2,
  },
  stepContainer: {
    flex: 1,
    paddingHorizontal: layout.margin,
  },
  componentBadge: {
    alignSelf: 'flex-start',
    marginBottom: 4,
  },
  componentName: {
    color: cook.textSecondary,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: fontWeight.semibold,
  },
  stepScrollView: {
    flex: 1,
  },
  stepScrollContent: {
    flexGrow: 1,
    paddingVertical: 16,
  },
  stepText: {
    color: cook.text,
    fontSize: 24,
    lineHeight: 32,
    fontWeight: fontWeight.normal,
    textAlign: 'left',
  },
  // Two lines tall even when the next step is one, so the button over it is easy to hit.
  nextStepSpace: { minHeight: 48, justifyContent: 'center' },
  nextStep: {
    color: cook.textSecondary,
    fontSize: 15,
    lineHeight: 20,
    paddingHorizontal: layout.margin,
    paddingTop: spacing.sm,
  },
  servingsRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, minHeight: 44, paddingHorizontal: layout.margin },
  servingsText: { color: cook.textSecondary, fontSize: 15, lineHeight: 20 },
  servingsReset: { minHeight: 44, justifyContent: 'center' },
  servingsResetText: { color: cook.actionText, fontSize: 15, lineHeight: 20, fontWeight: fontWeight.semibold },
  stepServings: { color: cook.textSecondary, fontSize: 15, lineHeight: 20, marginTop: 8 },
  completeSecond: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 8, paddingHorizontal: 12 },
  completeSecondText: { color: cook.actionText, fontSize: 17, lineHeight: 22, fontWeight: fontWeight.semibold, flexShrink: 1, textAlign: 'center' },
  moreBelow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  moreBelowOverNext: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, paddingTop: spacing.sm },
  unseen: { color: 'transparent' },
  alsoIn: { color: cook.textSecondary, fontSize: 15, lineHeight: 20, marginBottom: 12 },
  getOut: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginBottom: 12 },
  getOutText: { flex: 1, color: cook.textSecondary, fontSize: 15, lineHeight: 20 },
  nextStepLabel: {
    color: cook.text,
    fontWeight: fontWeight.semibold,
  },
  navigation: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    backgroundColor: cook.background,
  },
  navButton: {
    backgroundColor: cook.backgroundElevated, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: cook.border,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: 16,
    minHeight: 50,
    flex: 1,
    justifyContent: 'center',
    gap: spacing.xs,
  },
  navButtonNext: {
    flex: 2,
    backgroundColor: cook.tint,
    borderColor: cook.tint,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  navButtonDisabled: {
    opacity: 0.7,
  },
  navButtonText: {
    flexShrink: 1,
    color: cook.text,
    fontSize: 17, lineHeight: 22,
    fontWeight: fontWeight.semibold,
  },
  navButtonTextDisabled: {
    color: cook.textMuted,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  completeCard: {
    backgroundColor: cook.backgroundSecondary,
    borderRadius: radius.xl,
    flexShrink: 1,
    width: '100%',
    maxWidth: 400,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  completeContent: { alignItems: 'center', padding: 20 },
  completeIcon: {
    marginBottom: spacing.md,
  },
  completeTitle: {
    color: cook.text,
    fontSize: 28,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.xs,
    textAlign: 'center',
  },
  completeSubtitle: {
    color: cook.actionText,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.md,
    textAlign: 'center',
  },
  completeMessage: {
    color: cook.textSecondary,
    fontSize: fontSize.md,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  completeButton: {
    backgroundColor: cook.tint,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    minWidth: 200,
    maxWidth: '100%',
    alignItems: 'center',
    borderRadius: radius.full,
  },
  completeButtonText: {
    color: cook.onTint,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
    textAlign: 'center',
  },
});
