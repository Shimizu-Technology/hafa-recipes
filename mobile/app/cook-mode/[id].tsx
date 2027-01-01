import { PINNED_TEXT_SCALE, TextInput } from '@/components/Themed';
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
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useAuth } from '@clerk/expo';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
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
import { formatTime } from '@/components/CookTimerAccessory';
import { useScaledServings } from '@/hooks/useScaledServings';
import { usableEquipment } from '@/lib/recipeEquipment';
import { servingsLabel, unscaledSteps } from '@/lib/servingsNote';
import RecipeChatModal from '@/components/RecipeChatModal';
import { CookIngredientsList } from '@/components/CookIngredientsList';
import { RecipeIngredientGroup } from '@/components/RecipeIngredientGroup';
import { ingredientsByStep } from '@/lib/stepIngredients';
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
  const { id, scaleFactor: scaleFactorParam, servings: servingsParam } = useLocalSearchParams<{ 
    id: string; 
    scaleFactor?: string;
    servings?: string;
  }>();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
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
  const { resetServings } = useScaledServings(id, recipe?.extracted?.servings ?? 1);
  
  const [stepIndex, setCurrentStepIndex] = useState(0);
  const [showComplete, setShowComplete] = useState(false);
  const [view, setView] = useState<'steps' | 'ingredients' | 'equipment'>('steps');
  const [showChat, setShowChat] = useState(false);
  const { isSignedIn } = useAuth();
  const [showCustomTimer, setShowCustomTimer] = useState(false);
  const [showEditTimer, setShowEditTimer] = useState(false);
  const [customHours, setCustomHours] = useState('');
  const [customMinutes, setCustomMinutes] = useState('');
  const [customSeconds, setCustomSeconds] = useState('');
  const [gestureX, setGestureX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  
  // Timer presets in minutes
  const TIMER_PRESETS = [1, 5, 10, 15, 20, 30, 45, 60];
  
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
  const stepIngredients = useMemo(() => ingredientsByStep(steps,
    // "To taste" is not an amount to read off while cooking.
    (ingredient) => /[\d⅛¼⅓⅜½⅝⅔¾⅞]/.test(getIngredientAmount(ingredient).quantity ?? '')), [steps]);
  const forThisStep = stepIngredients[currentStepIndex] ?? [];
  const detectedTimes = useMemo(() => currentStep ? stepTimes(currentStep.step) : [], [currentStep]);
  const detectedTime = detectedTimes[0];
  const equipment = usableEquipment(recipe?.extracted?.equipment);
  const currentTimer = activeTimers.get(currentStepIndex);
  // Room for a running timer from the start, so starting or stopping one moves nothing below it:
  // the card and one line under it, or two rows and two lines once large text wraps them.
  const textScale = fontScale * appTextScale;
  const timerHeight = spacing.md + 4 + (textScale < 1.15 ? 60 + 20 * textScale : 68 + 28 * textScale + 40 * textScale);
  const isLastStep = currentStepIndex === steps.length - 1;

  // Get all ingredients
  const allIngredients = recipe?.extracted?.components?.flatMap(
    (c: RecipeComponent) => c.ingredients
  ) || [];
  const allTotals = forThisStep.every(({ isTotal }) => isTotal);
  const totalOf = currentStep?.componentName && currentStep.ingredients.length < allIngredients.length ? `all of ${currentStep.componentName}` : 'the whole recipe';

  const putTimer = (stepIndex: number, state: CookTimerState) => {
    if (!id) return;
    setTimer({
      recipeId: id,
      recipeTitle: recipe?.extracted?.title || 'Recipe',
      stepIndex,
      stepText: steps[stepIndex]?.step || 'Timer complete!',
      sound: soundPreference,
      scaleFactor: scaleFactor !== 1 ? scaleFactor : undefined,
      servings: currentServings ?? undefined,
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

  // Timer controls - with background notification support
  const startCustomTimer = async (minutes: number) => {
    await startTimerWithSeconds(minutes * 60);
  };

  const startTimerWithSeconds = async (totalSeconds: number) => {
    if (totalSeconds <= 0) return;
    
    mediumHaptic();
    const endTime = Date.now() + (totalSeconds * 1000);
    
    putTimer(currentStepIndex, { remaining: totalSeconds, total: totalSeconds, isPaused: false, endTime });
    setShowCustomTimer(false);
    setShowEditTimer(false);
    setCustomHours('');
    setCustomMinutes('');
    setCustomSeconds('');
    
    // Schedule background notification
    await scheduleTimerNotification(
      currentStepIndex,
      totalSeconds,
      currentStep?.step || 'Timer complete!',
      soundPreference,
      endTime,
    );
  };

  const handleStartCustomInput = async () => {
    const hours = parseInt(customHours) || 0;
    const minutes = parseInt(customMinutes) || 0;
    const seconds = parseInt(customSeconds) || 0;
    const totalSeconds = (hours * 3600) + (minutes * 60) + seconds;
    
    if (totalSeconds > 0) {
      await startTimerWithSeconds(totalSeconds);
    }
  };

  const openEditTimer = () => {
    if (detectedTime) {
      const { seconds } = detectedTime, hours = Math.floor(seconds / 3600), mins = Math.floor(seconds / 60) % 60, secs = seconds % 60;
      setCustomHours(hours > 0 ? hours.toString() : '');
      setCustomMinutes(mins > 0 ? mins.toString() : '');
      setCustomSeconds(secs > 0 ? secs.toString() : '');
    }
    setShowEditTimer(true);
  };

  const togglePauseTimer = async () => {
    if (currentTimer && currentTimer.remaining > 0) {
      lightHaptic();
      const nowPaused = !currentTimer.isPaused;
      
      if (nowPaused) {
        // Pausing - cancel the notification
        // Keep remaining time as-is (will resume from here)
        setTimer({ ...currentTimer, isPaused: true });
        await pauseTimerNotification(currentStepIndex);
      } else {
        // Resuming - reschedule notification with remaining time
        const newEndTime = Date.now() + (currentTimer.remaining * 1000);
        setTimer({ ...currentTimer, isPaused: false, endTime: newEndTime });
        await resumeTimerNotification(
          currentStepIndex,
          currentTimer.remaining,
          currentStep?.step || 'Timer complete!',
          soundPreference,
          newEndTime,
        );
      }
    }
  };

  const resetTimer = async () => {
    if (currentTimer) {
      mediumHaptic();
      const newEndTime = Date.now() + (currentTimer.total * 1000);
      
      putTimer(currentStepIndex, { remaining: currentTimer.total, total: currentTimer.total, isPaused: false, endTime: newEndTime });
      
      // Reschedule notification with full time
      await scheduleTimerNotification(
        currentStepIndex,
        currentTimer.total,
        currentStep?.step || 'Timer complete!',
        soundPreference,
        newEndTime,
      );
    }
  };

  const stopTimer = async () => {
    lightHaptic();
    
    if (id) removeTimer(id, currentStepIndex);
    await cancelTimerNotification(currentStepIndex);
  };

  const putAway = (timer: CookTimer) => {
    removeTimer(timer.recipeId, timer.stepIndex);
    void cancelTimerAlert(cookTimerScope(generation, timer.recipeId), timer.stepIndex);
  };

  const openTimer = (timer: CookTimer) => {
    lightHaptic();
    if (timer.recipeId === id) {
      setView('steps');
      if (timer.stepIndex < steps.length) setCurrentStepIndex(timer.stepIndex);
      return;
    }
    // The new screen reads its place from here, after this write.
    void writeCookModeStep(timer.recipeId, String(timer.stepIndex), generation).catch(() => undefined);
    router.replace({ pathname: '/cook-mode/[id]', params: {
      id: timer.recipeId,
      ...(timer.scaleFactor !== undefined && { scaleFactor: String(timer.scaleFactor) }),
      ...(timer.servings !== undefined && { servings: String(timer.servings) }),
    } });
  };

  const handleClose = () => {
    lightHaptic();
    router.back();
  };

  const handleFinish = (addNote = false) => {
    successHaptic();
    clearSavedStep(); // Clear progress when recipe is completed
    // A timer still counting keeps going, with its alert, in the floating pill. Finished and paused ones go.
    activeTimers.forEach(timer => {
      if (timer.isPaused || timer.remaining === 0) putAway(timer);
    });
    setShowComplete(false);
    // The recipe page under this one has the note, so it opens there.
    if (addNote) router.dismissTo({ pathname: '/recipe/[id]', params: { id, note: 'add' } });
    else router.back();
  };

  /** The recipe's own amounts again, here and on its page. */
  const backToRecipeServings = () => {
    lightHaptic();
    void resetServings();
    router.setParams({ scaleFactor: undefined, servings: undefined });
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

  // The step on screen shows its own timer; every other one stays in view here.
  const otherTimers = [...timers.values()].filter(timer => view !== 'steps' || timer.recipeId !== id || timer.stepIndex !== currentStepIndex);
  const timerStrip = <CookTimerStrip recipeId={id} onOpen={openTimer}
    onDismiss={timer => { lightHaptic(); putAway(timer); }} timers={otherTimers} />;

  // Sits above Back and Next, which stay pinned to the bottom when it appears after a timer starts (UI-07).
  const alertsRow = (view === 'steps' || activeTimers.size > 0) && (hasPermission === false || hasAlertFailure) && (
    <RNView style={{ paddingHorizontal: 16, paddingBottom: 4, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
      <Text style={{ color: cook.textMuted, fontSize: 13, lineHeight: 18 }} accessibilityLiveRegion="polite">Alerts are off outside the app ·</Text>
      {hasPermission !== true ? <TouchableOpacity onPress={() => { void Linking.openSettings().catch(() => Alert.alert('Could not open Settings', 'Open your device Settings to allow notifications for Håfa Recipes.')); }} accessibilityRole="button" accessibilityLabel="Open notification settings" style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: cook.actionText, fontSize: 13, lineHeight: 18 }}>Open Settings</Text>
      </TouchableOpacity> : <TouchableOpacity onPress={() => { void retryFailedAlerts(); }} accessibilityRole="button" accessibilityLabel="Retry alert" style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: cook.actionText, fontSize: 13, lineHeight: 18 }}>Retry alert</Text>
      </TouchableOpacity>}
    </RNView>
  );

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: true, title: recipe?.extracted.title || 'Cook', headerShadowVisible: false,
        headerTitleStyle: { fontFamily: fontFamily.recipeTitle, fontSize: Math.round(17 * appTextScale), color: cook.text },
        headerLeft: () => <TouchableOpacity onPress={handleClose} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Exit cook mode"><Ionicons name="close" size={24} color={cook.text} /></TouchableOpacity>,
        ...headerRightOptions(() => isSignedIn ? <HeaderAskButton onPress={() => { lightHaptic(); setShowChat(true); }}
          accessibilityLabel={`Ask Håfa about step ${currentStepIndex + 1}`} accessibilityHint="Opens chat. Your step and timers stay where they are." /> : <></>) }} />
      <StatusBar barStyle={appearance === 'dark' ? 'light-content' : 'dark-content'} />

      {(usingOffline || error) && <Text accessibilityRole="alert" style={{ color: cook.text, padding: 12 }}>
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
          <Text style={styles.servingsText}>{servingsLabel(displayedServings, isScaled ? recipe.extracted.servings : null)}</Text>
          {isScaled && <TouchableOpacity onPress={backToRecipeServings} style={styles.servingsReset} accessibilityRole="button"
            accessibilityLabel={`Go back to ${recipe.extracted.servings} servings`}>
            <Text style={styles.servingsResetText}>{`Back to ${recipe.extracted.servings}`}</Text>
          </TouchableOpacity>}
        </RNView>}
        <CookIngredientsList ingredients={allIngredients} components={recipe.extracted.components} scaleFactor={scaleFactor} isScaled={isScaled}
        warningColor={colors.warning} scaleFontSize={scaleFontSize} /></> : <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: layout.margin, paddingVertical: 16 }}>
          <RecipeEquipmentList equipment={equipment} />
        </ScrollView>}
        {(otherTimers.length > 0 || alertsRow) && <RNView style={{ paddingBottom: insets.bottom }}>{timerStrip}{alertsRow}</RNView>}</> : <>
      {/* Step Counter & Progress */}
      <RNView style={[styles.progressSection, largeText && { paddingBottom: 4 }]}>
        <Text style={[styles.stepCounter, largeText && { marginBottom: 4 }]}>
          Step {currentStepIndex + 1} <Text style={styles.stepCounterMuted}>of {steps.length}</Text>
        </Text>
        <RNView style={styles.progressContainer} testID="cook-progress">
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
        <ScrollView key={currentStepIndex}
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
          <Text style={[styles.stepText, stepTextSize(currentStep.step, largeText)]}>
            {currentStep.step}
          </Text>
          {/* The list under the step is scaled and the sentence isn't, so both numbers are on screen together. */}
          {isScaled && recipe.extracted.servings && <Text style={styles.stepServings}>{unscaledSteps(recipe.extracted.servings, 'this step', currentServings)}</Text>}

          {/* The timer belongs to the step, so it sits right under it. */}
          <RNView style={[styles.timerSection, (currentTimer || detectedTime) && { minHeight: timerHeight }]}>
            {currentTimer ? (
              <RNView style={styles.timerCard}>
                {/* Timer Display */}
                <RNView style={styles.timerDisplay} accessible accessibilityRole="timer"
                  accessibilityLabel={currentTimer.remaining === 0 ? 'Timer done' : `Timer, ${formatTime(currentTimer.remaining)} left${currentTimer.isPaused ? ', paused' : ''}`}>
                  <Ionicons 
                    name={currentTimer.remaining === 0 ? "checkmark-circle" : (currentTimer.isPaused ? "pause-circle" : "time")} 
                    size={28} 
                    color={cook.actionText}
                  />
                  <Text style={[
                    styles.timerText,
                    currentTimer.remaining === 0 && styles.timerComplete
                  ]}>
                    {currentTimer.remaining === 0 ? "Timer Done!" : formatTime(currentTimer.remaining)}
                  </Text>
                </RNView>
                
                {/* Progress Bar */}
                <RNView style={styles.timerProgress}>
                  <RNView 
                    style={[
                      styles.timerProgressFill, 
                      { width: `${((currentTimer.total - currentTimer.remaining) / currentTimer.total) * 100}%` }
                    ]} 
                  />
                </RNView>

                {/* Timer Controls */}
                <RNView style={styles.timerControls}>
                  {currentTimer.remaining > 0 ? (
                    <>
                      <TouchableOpacity
                        onPress={togglePauseTimer}
                        style={styles.timerControlButton}
                        accessibilityRole="button"
                        accessibilityLabel={currentTimer.isPaused ? 'Resume timer' : 'Pause timer'}
                      >
                        <Ionicons 
                          name={currentTimer.isPaused ? "play" : "pause"} 
                          size={22} 
                          color={cook.text} 
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={resetTimer}
                        style={styles.timerControlButton}
                        accessibilityRole="button"
                        accessibilityLabel="Restart timer"
                      >
                        <Ionicons name="refresh" size={22} color={cook.text} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={stopTimer}
                        style={styles.timerControlButton}
                        accessibilityRole="button"
                        accessibilityLabel="Stop timer"
                      >
                        <Ionicons name="stop" size={22} color={cook.text} />
                      </TouchableOpacity>
                    </>
                  ) : (
                    <TouchableOpacity onPress={resetTimer} style={styles.timerRestartButton} accessibilityRole="button">
                      <Ionicons name="refresh" size={20} color={cook.onTint} />
                      <Text style={styles.timerRestartText}>Restart Timer</Text>
                    </TouchableOpacity>
                  )}
                </RNView>
              </RNView>
          ) : detectedTime ? (
              <RNView style={styles.detectedTimerRow}>
                {detectedTimes.slice(0, 3).map(({ seconds, display }, index) => <TouchableOpacity key={seconds} onPress={() => { void startTimerWithSeconds(seconds); }}
                  style={styles.timerButton} accessibilityRole="button" accessibilityLabel={`Start ${display} timer`}>
                  <Ionicons name="timer-outline" size={22} color={cook.text} />
                  {/* One time reads as a sentence; with more, each button is its own time. */}
                  <Text style={styles.timerButtonText}>{detectedTimes.length > 1 ? display : `Start ${display} timer`}</Text>
                </TouchableOpacity>)}
                <TouchableOpacity
                  onPress={openEditTimer}
                  style={styles.editTimerButton}
                  accessibilityRole="button"
                  accessibilityLabel="Edit timer duration"
                >
                  <Ionicons name="pencil" size={18} color={cook.text} />
                </TouchableOpacity>
              </RNView>
          ) : (
            <TouchableOpacity onPress={() => setShowCustomTimer(true)} style={[styles.addTimerButton, { alignSelf: 'flex-start', paddingVertical: 8, marginTop: 0, minHeight: 44 }]} accessibilityRole="button" accessibilityLabel="Add timer">
              <Ionicons name="add-circle-outline" size={22} color={cook.textSecondary} />
              <Text style={styles.addTimerButtonText}>Add Timer</Text>
            </TouchableOpacity>
            )}
            {currentTimer && currentTimer.remaining > 0 ? (
              <Text style={styles.timerNote} accessibilityLiveRegion="polite">
                {currentTimer.isPaused ? 'Clock paused' : timesOneSide(currentStep.step) && currentTimer.total === detectedTime?.seconds ? 'Times one side' : 'Clock running'}{' · '}
                {currentTimer.isPaused ? 'Alert paused' : alertStatus(currentStepIndex) === 'scheduling' ? 'Setting up alert…' : hasPermission !== false && hasScheduledNotification(currentStepIndex) ? 'Alert scheduled' : 'No alert scheduled'}
              </Text>
            ) : detectedTime && timesOneSide(currentStep.step) ? (
              <Text style={styles.timerNote}>Times one side. Restart it when you turn.</Text>
            ) : null}
          </RNView>

          {forThisStep.length > 0 && <RecipeIngredientGroup title="For this step" ingredients={forThisStep.map(({ ingredient }) => ingredient)}
            scaleFactor={scaleFactor} isScaled={isScaled} scaleFontSize={scaleFontSize}
            caption={allTotals ? `${forThisStep.length > 1 ? 'Amounts are' : 'Amount is'} for ${totalOf}` : undefined}
            remark={(index) => (allTotals || !forThisStep[index].isTotal ? undefined : `For ${totalOf}`)} />}
        </ScrollView>
      </Animated.View>

      {timerStrip}
      {alertsRow}
      {!largeText && nextStep && <Text style={styles.nextStep} numberOfLines={2} accessibilityLabel={`Next: ${nextStep.step}`}>
        <Text style={styles.nextStepLabel}>Next  </Text>{nextStep.step}
      </Text>}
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
        }} servings={isScaled && recipe.extracted.servings ? { making: currentServings!, written: recipe.extracted.servings } : undefined}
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
          <RNView style={styles.completeCard}>
            <Ionicons
              name="checkmark-circle"
              size={64}
              color={cook.actionText}
              style={styles.completeIcon}
            />
            <Text style={styles.completeTitle}>Recipe Complete!</Text>
            <Text style={styles.completeSubtitle}>{recipe.extracted.title}</Text>
            <Text style={styles.completeMessage}>
              Great job! You've finished all {steps.length} steps.{countingTimers > 0 ? ` ${countingTimers === 1 ? '1 timer is' : `${countingTimers} timers are`} still running.` : ''}
            </Text>
            <TouchableOpacity onPress={() => handleFinish()} style={styles.completeButton} accessibilityRole="button">
              <Text style={styles.completeButtonText}>Done cooking</Text>
            </TouchableOpacity>
            {isSignedIn && <TouchableOpacity onPress={() => handleFinish(true)} style={styles.completeSecond} accessibilityRole="button"
              accessibilityHint="Ends cooking and opens your private note on this recipe">
              <Ionicons name="pencil-outline" size={20} color={cook.actionText} />
              <Text style={styles.completeSecondText}>Add a note</Text>
            </TouchableOpacity>}
            <TouchableOpacity onPress={() => setShowComplete(false)} style={styles.completeSecond} accessibilityRole="button">
              <Text style={[styles.completeSecondText, { color: cook.textSecondary }]}>Back to the last step</Text>
            </TouchableOpacity>
          </RNView>
        </RNView>
      </Modal>

      {/* Custom Timer Modal */}
      <Modal
        visible={showCustomTimer}
        animationType="fade"
        transparent={true}
      >
        <KeyboardAvoidingView 
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <TouchableOpacity 
            style={styles.modalOverlayTouch} 
            activeOpacity={1} 
            onPress={() => setShowCustomTimer(false)}
            // Backdrop wraps the sheet: keep it out of the accessibility tree so
            // screen readers can reach the controls inside.
            accessible={false}
          >
            <RNView style={styles.customTimerCard} onStartShouldSetResponder={() => true}>
              <Text style={styles.customTimerTitle}>Set Timer</Text>
              <Text style={styles.customTimerSubtitle}>Quick presets</Text>
              
              <RNView style={styles.timerPresetGrid}>
                {TIMER_PRESETS.map((minutes) => (
                  <TouchableOpacity
                    key={minutes}
                    style={styles.timerPresetButton}
                    onPress={() => startCustomTimer(minutes)}
                    accessibilityRole="button"
                    accessibilityLabel={minutes >= 60
                      ? `Start ${minutes / 60} hour timer`
                      : `Start ${minutes} minute timer`}
                  >
                    <Text style={styles.timerPresetValue}>
                      {minutes >= 60 ? `${minutes / 60}` : minutes}
                    </Text>
                    <Text style={styles.timerPresetUnit}>
                      {minutes >= 60 ? 'hour' : 'min'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </RNView>

              {/* Custom Input Section */}
              <Text style={[styles.customTimerSubtitle, { marginTop: spacing.lg }]}>Or enter custom time</Text>
              <RNView style={styles.customInputRow}>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer hours"
                    value={customHours}
                    onChangeText={setCustomHours}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>hrs</Text>
                </RNView>
                <Text style={styles.customInputSeparator}>:</Text>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer minutes"
                    value={customMinutes}
                    onChangeText={setCustomMinutes}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>min</Text>
                </RNView>
                <Text style={styles.customInputSeparator}>:</Text>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer seconds"
                    value={customSeconds}
                    onChangeText={setCustomSeconds}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>sec</Text>
                </RNView>
              </RNView>
              
              <TouchableOpacity 
                style={[
                  styles.startCustomButton,
                  (!customHours && !customMinutes && !customSeconds) && styles.startCustomButtonDisabled
                ]} 
                onPress={handleStartCustomInput}
                disabled={!customHours && !customMinutes && !customSeconds}
                accessibilityRole="button"
                accessibilityState={{ disabled: !customHours && !customMinutes && !customSeconds }}
              >
                <Ionicons name="play" size={18} color={cook.onTint} />
                <Text style={styles.startCustomButtonText}>Start Timer</Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button" 
                style={styles.customTimerCancel} 
                onPress={() => {
                  setShowCustomTimer(false);
                  setCustomHours('');
                  setCustomMinutes('');
                  setCustomSeconds('');
                }}
              >
                <Text style={styles.customTimerCancelText}>Cancel</Text>
              </TouchableOpacity>
            </RNView>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      {/* Edit Detected Timer Modal */}
      <Modal
        visible={showEditTimer}
        animationType="fade"
        transparent={true}
      >
        <KeyboardAvoidingView 
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <TouchableOpacity 
            style={styles.modalOverlayTouch} 
            activeOpacity={1} 
            onPress={() => setShowEditTimer(false)}
            // Backdrop wraps the sheet: keep it out of the accessibility tree so
            // screen readers can reach the controls inside.
            accessible={false}
          >
            <RNView style={styles.customTimerCard} onStartShouldSetResponder={() => true}>
              <Text style={styles.customTimerTitle}>Edit Timer</Text>
              <Text style={styles.customTimerSubtitle}>
                {detectedTime ? `Detected: ${detectedTime.display}` : 'Set your preferred time'}
              </Text>
              
              <RNView style={styles.customInputRow}>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer hours"
                    value={customHours}
                    onChangeText={setCustomHours}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>hrs</Text>
                </RNView>
                <Text style={styles.customInputSeparator}>:</Text>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer minutes"
                    value={customMinutes}
                    onChangeText={setCustomMinutes}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>min</Text>
                </RNView>
                <Text style={styles.customInputSeparator}>:</Text>
                <RNView style={styles.customInputGroup}>
                  <TextInput
                    style={styles.customTimeInput}
                    accessibilityLabel="Timer seconds"
                    value={customSeconds}
                    onChangeText={setCustomSeconds}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={cook.textMuted}
                    maxLength={2}
                  />
                  <Text style={styles.customInputLabel}>sec</Text>
                </RNView>
              </RNView>
              
              <TouchableOpacity 
                style={[
                  styles.startCustomButton,
                  (!customHours && !customMinutes && !customSeconds) && styles.startCustomButtonDisabled
                ]} 
                onPress={handleStartCustomInput}
                disabled={!customHours && !customMinutes && !customSeconds}
                accessibilityRole="button"
                accessibilityState={{ disabled: !customHours && !customMinutes && !customSeconds }}
              >
                <Ionicons name="play" size={18} color={cook.onTint} />
                <Text style={styles.startCustomButtonText}>Start Timer</Text>
              </TouchableOpacity>

              <TouchableOpacity
                accessibilityRole="button" 
                style={styles.customTimerCancel} 
                onPress={() => {
                  setShowEditTimer(false);
                  setCustomHours('');
                  setCustomMinutes('');
                  setCustomSeconds('');
                }}
              >
                <Text style={styles.customTimerCancelText}>Cancel</Text>
              </TouchableOpacity>
            </RNView>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.xs,
  },
  headerButton: {
    width: 44,
    height: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 22,
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
  },
  recipeTitle: {
    color: cook.textSecondary,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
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
  getOut: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginBottom: 12 },
  getOutText: { flex: 1, color: cook.textSecondary, fontSize: 15, lineHeight: 20 },
  nextStepLabel: {
    color: cook.text,
    fontWeight: fontWeight.semibold,
  },
  // Tall enough for the running timer and its line from the start, so what's below stays put when it begins (UI-07).
  timerSection: {
    paddingTop: spacing.md,
    marginBottom: spacing.sm,
    gap: 4,
  },
  timerNote: {
    color: cook.textMuted,
    fontSize: 15,
    lineHeight: 20,
  },
  timerButton: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: cook.tint + '20',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: radius.full,
    gap: spacing.sm,
    minHeight: 44,
  },
  timerButtonText: {
    flexShrink: 1,
    color: cook.actionText,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  detectedTimerRow: {
    alignSelf: 'flex-start', flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  editTimerButton: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    backgroundColor: cook.backgroundElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timerCard: {
    alignSelf: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8,
    backgroundColor: cook.tint + '18',
    borderRadius: 20,
    padding: 8,
  },
  timerDisplay: {
    flexShrink: 1, minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 0,
  },
  timerText: {
    flexShrink: 1,
    color: cook.actionText,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: fontWeight.bold,
    fontVariant: ['tabular-nums'],
  },
  timerComplete: {
    color: cook.actionText,
    fontSize: 22, lineHeight: 28,
  },
  timerProgress: {
    position: 'absolute', left: 12, right: 12, bottom: 2,
    height: 2,
    backgroundColor: cook.border,
    borderRadius: 2,
    overflow: 'hidden',
  },
  timerProgressFill: {
    height: '100%',
    backgroundColor: cook.actionText,
  },
  timerControls: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 4,
  },
  timerControlButton: {
    width: 44,
    height: 44,
    borderRadius: 24,
    backgroundColor: cook.backgroundElevated,
    justifyContent: 'center',
    alignItems: 'center',
  },
  timerRestartButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: cook.tint,
    paddingVertical: spacing.sm,
    paddingHorizontal: 16,
    borderRadius: radius.full,
    gap: spacing.sm,
  },
  timerRestartText: {
    color: cook.onTint,
    fontSize: fontSize.sm,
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
    alignItems: 'center',
  },
  modalOverlayTouch: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
  },
  completeCard: {
    backgroundColor: cook.backgroundSecondary,
    borderRadius: radius.xl,
    padding: spacing.xl,
    alignItems: 'center',
    marginHorizontal: spacing.lg,
  },
  completeIcon: {
    marginBottom: spacing.md,
  },
  completeTitle: {
    color: cook.text,
    fontSize: 28,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.xs,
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
    paddingHorizontal: spacing.xl * 2,
    borderRadius: radius.full,
  },
  completeButtonText: {
    color: cook.onTint,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
  },
  ingredientsCard: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: cook.backgroundSecondary,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '70%',
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: cook.border,
  },
  ingredientsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: cook.border,
  },
  ingredientsTitle: {
    color: cook.text,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  ingredientsSubtitle: {
    color: cook.actionText,
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  closeIngredients: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // Add Timer Button (when no detected time)
  addTimerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
    borderStyle: 'dashed',
    paddingVertical: spacing.md,
    paddingHorizontal: 16,
    borderRadius: radius.full,
    gap: spacing.sm,
  },
  addTimerButtonText: {
    color: cook.textSecondary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  // Custom Timer Modal
  customTimerCard: {
    backgroundColor: cook.backgroundSecondary,
    borderRadius: radius.xl,
    padding: spacing.xl,
    marginHorizontal: spacing.lg,
    alignItems: 'center',
  },
  customTimerTitle: {
    color: cook.text,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.xs,
  },
  customTimerSubtitle: {
    color: cook.textSecondary,
    fontSize: fontSize.sm,
    marginBottom: spacing.lg,
  },
  timerPresetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  timerPresetButton: {
    width: 70,
    height: 70,
    borderRadius: radius.full,
    backgroundColor: cook.backgroundElevated,
    justifyContent: 'center',
    alignItems: 'center',
  },
  timerPresetValue: {
    color: cook.actionText,
    fontSize: 24,
    fontWeight: fontWeight.bold,
  },
  timerPresetUnit: {
    color: cook.textSecondary,
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  customTimerCancel: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
  },
  customTimerCancelText: {
    color: cook.textSecondary,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  customInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.md,
    gap: spacing.xs,
  },
  customInputGroup: {
    alignItems: 'center',
  },
  customTimeInput: {
    width: 60,
    height: 50,
    backgroundColor: cook.backgroundElevated,
    borderRadius: radius.md,
    color: cook.text,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    textAlign: 'center',
  },
  customInputLabel: {
    color: cook.textSecondary,
    fontSize: fontSize.xs,
    marginTop: spacing.xs,
  },
  customInputSeparator: {
    color: cook.textMuted,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.lg,
  },
  startCustomButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: cook.tint,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.full,
    marginTop: spacing.lg,
    gap: spacing.sm,
  },
  startCustomButtonDisabled: {
    opacity: 0.45,
  },
  startCustomButtonText: {
    color: cook.onTint,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
