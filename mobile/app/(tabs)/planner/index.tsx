import { loadFailed } from '@/lib/loadFailed';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { api } from '@/lib/api';
import * as Crypto from 'expo-crypto';
import { useQuery } from '@tanstack/react-query';
/**
 * Meal Planner Screen
 *
 * Shows a weekly meal plan with breakfast, lunch, dinner, and snack slots.
 * Users can add recipes to slots, navigate between weeks, and add all
 * ingredients to their grocery list.
 */

import { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  View as RNView,
  RefreshControl,
  Alert,
  Dimensions,
  ActivityIndicator,
  Modal,
  ActionSheetIOS,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { useAuth } from '@clerk/expo';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';

import { IconButton, View, Text, TextScaleContext, Button, LIST_HEADER_TEXT_SCALE, useColors } from '@/components/Themed';
import { SignInBanner } from '@/components/SignInBanner';
import { AnimatedListItem, ScalePressable } from '@/components/Animated';
import RecipePickerModal from '@/components/RecipePickerModal';
import { PlannerRecipeHandoffCard } from '@/components/PlannerRecipeHandoffCard';
import { PlannedMealSheet, type PlannedMealUpdate } from '@/components/PlannedMealSheet';
import { PlanGroceryReview } from '@/components/PlanGroceryReview';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import {
  useMealPlanWeek,
  useAddMeal,
  mealPlanKeys,
  useUpdateMeal,
  useDeleteMeal,
  useAddPlanToGrocery,
  formatDateForApi,
  getWeekStart,
  formatDayLabel,
  formatFullDayLabel,
  isToday,
  parseDateFromApi,
} from '@/hooks/useMealPlan';
import { MealPlanEntry, MealType, RecipeListItem } from '@/types/recipe';
import { useRecipe } from '@/hooks/useRecipes';
import { layout, spacing, fontSize, fontWeight, radius, fontFamily } from '@/constants/Colors';
import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { reportScreenDock, useTabScrollEndPadding } from '@/lib/bottomOverlay';
import { openAskHafa } from '@/lib/askHafa';
import { AskBarButton } from '@/components/RecipeCookBar';
import { mealServings, shoppingDays, shoppingDaysLabel, spokenDays } from '@/lib/planGroceries';
import { useToday } from '@/hooks/useToday';
import { useTabScrollToTop } from '@/lib/tabScrollToTop';
import { haptics, lightHaptic, successHaptic } from '@/utils/haptics';
import { showToast } from '@/lib/toast';
import {
  buildMealPlanEntry,
  parsePlannerDateParam,
  parsePlannerRecipeParam,
  type MealPlanRecipe,
} from '@/lib/plannerNavigation';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { appRoutes } from '@/lib/routes';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const DAY_WIDTH = (SCREEN_WIDTH - spacing.lg * 2 - spacing.sm * 6) / 7;

type MealTypeMeta = { type: MealType; icon: keyof typeof Ionicons.glyphMap; label: string };

const MEAL_TYPES: MealTypeMeta[] = [
  { type: 'breakfast', icon: 'sunny-outline', label: 'Breakfast' },
  { type: 'lunch', icon: 'cafe-outline', label: 'Lunch' },
  { type: 'dinner', icon: 'restaurant-outline', label: 'Dinner' },
  { type: 'snack', icon: 'nutrition-outline', label: 'Snack' },
];

const PLANNER_PREVIEW_MEALS: Array<{
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  title: string;
  detail: string;
}> = [
  {
    icon: 'sunny-outline',
    label: 'Breakfast',
    title: 'Fresh fruit bowl',
    detail: 'Light start before the day gets busy',
  },
  {
    icon: 'cafe-outline',
    label: 'Lunch',
    title: 'Tinaktak rice bowl',
    detail: 'Save a family favorite into the week',
  },
  {
    icon: 'restaurant-outline',
    label: 'Dinner',
    title: 'Sheet-pan chicken',
    detail: 'Send ingredients straight to groceries',
  },
];

// Day selector pill component
function DayPill({
  date,
  isSelected,
  colors,
  onPress,
  mealTitles,
}: {
  mealTitles?: string[];
  date: Date;
  isSelected: boolean;
  colors: ReturnType<typeof useColors>;
  onPress: () => void;
}) {
  const label = formatDayLabel(date);
  const today = isToday(date);

  return (
    <ScalePressable
      style={[
        styles.dayPill,
        mealTitles && { width: 128 },
        {
          backgroundColor: isSelected ? colors.text : colors.card,
          borderColor: today ? colors.tint : colors.cardBorder,
        },
      ]}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={`${date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${today ? ', today' : ''}${mealTitles ? `, ${mealTitles.length} meals, ${mealTitles.join(', ')}` : ''}`}
      accessibilityState={{ selected: isSelected, checked: isSelected }}
    >
      <Text
        style={[
          styles.dayPillLabel,
          { color: isSelected ? colors.background : colors.textMuted },
        ]}
      >
        {label.day}
      </Text>
      <Text
        style={[
          styles.dayPillNumber,
          { color: isSelected ? colors.background : colors.text },
        ]}
      >
        {label.number}
      </Text>
      {mealTitles && <Text style={{ color: isSelected ? colors.background : colors.textMuted }} numberOfLines={2}>
        {mealTitles.length ? `${mealTitles.length} meals · ${mealTitles.join(' · ')}` : 'No meals'}
      </Text>}
      {today && (
        <RNView
          style={[
            styles.todayDot,
            { backgroundColor: isSelected ? colors.background : colors.tint },
          ]}
        />
      )}
    </ScalePressable>
  );
}

// Meal slot component (shows either a recipe or "Add" button)
/** Render one meal-plan slot and its assigned recipe, if present. */
export function MealSlot({
  mealType,
  entries,
  colors,
  onAdd,
  onChange,
  onViewRecipe,
  pendingRecipeTitle,
  isAdding,
  isAddDisabled,
  entriesOnly = false,
}: {
  entriesOnly?: boolean;
  mealType: MealTypeMeta;
  entries: MealPlanEntry[];
  colors: ReturnType<typeof useColors>;
  onAdd: () => void;
  onChange: (entry: MealPlanEntry) => void;
  onViewRecipe: (entry: MealPlanEntry) => void;
  pendingRecipeTitle?: string;
  isAdding: boolean;
  isAddDisabled: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  // Servings sit beside the title only where both have room.
  const textScale = fontScale * useContext(TextScaleContext);
  const tight = width < 360 || textScale >= 1.3;
  const stacked = (entry: MealPlanEntry) => tight || mealServings(entry).length > 10;
  return (
    <RNView style={styles.mealSlot}>
      {!entriesOnly && entries.length > 0 && <RNView style={styles.mealSlotHeader}>
        <RNView style={[styles.mealIcon, { backgroundColor: colors.tint + '15' }]}>
          <Ionicons name={mealType.icon} size={18} color={colors.actionText} />
        </RNView>
        <Text style={[styles.mealLabel, { color: colors.text }]}>
          {mealType.label}
        </Text>
      </RNView>}

      {entries.length === 0 ? (entriesOnly ? null : (
        <TouchableOpacity
          style={[
            styles.addMealButton,
            { backgroundColor: 'transparent' },
          ]}
          onPress={onAdd}
          disabled={isAddDisabled}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={pendingRecipeTitle
            ? `Plan ${pendingRecipeTitle} for ${mealType.label}`
            : `Add ${mealType.label}`}
          accessibilityState={{ busy: isAdding, disabled: isAddDisabled }}
        >
          {isAdding ? (
            <>
              <ActivityIndicator size="small" color={colors.actionText} />
              <Text style={[styles.addMealText, { color: colors.actionText }]}>Adding...</Text>
            </>
          ) : (
            <>
              <Ionicons name={pendingRecipeTitle ? 'calendar-outline' : 'add'} size={20} color={colors.actionText} />
              <Text style={[styles.addMealText, { color: colors.actionText }]}>
                {pendingRecipeTitle ? 'Plan here' : `Add ${mealType.label.toLowerCase()}`}
              </Text>
            </>
          )}
        </TouchableOpacity>
      )) : (
        <RNView style={styles.mealEntries}>
          {entries.map((entry) => (
            <RNView
              key={entry.id}
              style={[
                styles.mealCard,
                { backgroundColor: 'transparent' },
              ]}
            >
              {/* At the largest text sizes the title needs the photo's width. */}
              {textScale < 1.6 && <TouchableOpacity onPress={() => onViewRecipe(entry)} accessible={false}>
              <RecipeThumbnail
                uri={entry.recipe_thumbnail}
                style={styles.mealThumbnail}
                accessibilityLabel={`${entry.recipe_title} photo`}
                placeholderIconSize={16}
              /></TouchableOpacity>}
              <RNView style={styles.mealCardContent}>
                {/* Two 44pt targets side by side, or one above the other when the title needs the width. */}
                <RNView style={stacked(entry) ? null : styles.mealCardRow}>
                  <ScalePressable onPress={() => onViewRecipe(entry)} style={[{ minHeight: 44, justifyContent: 'center' }, !stacked(entry) && { flex: 1 }]}
                    accessibilityRole="button" accessibilityLabel={`Open ${entry.recipe_title}, ${mealType.label}`}>
                    <Text style={[styles.mealCardTitle, { color: colors.text }]}>{entry.recipe_title}</Text>
                    <Text style={[styles.mealCardLabel, { color: colors.textSecondary }]}>{mealType.label}</Text>
                  </ScalePressable>
                  <TouchableOpacity onPress={() => onChange(entry)} style={styles.mealServings}
                    accessibilityRole="button" accessibilityLabel={`${mealServings(entry)}. Edit servings for ${entry.recipe_title}`}>
                    <Text style={[styles.mealCardLabel, { color: colors.actionText }]}>{mealServings(entry)}</Text>
                  </TouchableOpacity>
                </RNView>
                {entry.notes && (
                  <Text
                    style={[styles.mealCardNotes, { color: colors.textSecondary }]}
                  >
                    {entry.notes}
                  </Text>
                )}
              </RNView>

              <IconButton
                icon="ellipsis-horizontal"
                accessibilityLabel={`Change or remove ${entry.recipe_title || 'recipe'}, ${mealType.label}`}
                onPress={() => onChange(entry)}
              />
            </RNView>
          ))}
          {!entriesOnly && (pendingRecipeTitle ? (
            <TouchableOpacity
              style={[styles.planHereButton, { borderColor: colors.tint }]}
              onPress={onAdd}
              disabled={isAddDisabled}
              accessibilityRole="button"
              accessibilityLabel={`Plan ${pendingRecipeTitle} for ${mealType.label}`}
              accessibilityState={{ busy: isAdding, disabled: isAddDisabled }}
            >
              {isAdding ? (
                <ActivityIndicator size="small" color={colors.actionText} />
              ) : (
                <Ionicons name="calendar-outline" size={16} color={colors.actionText} />
              )}
              <Text style={[styles.planHereText, { color: colors.actionText }]}>
                {isAdding ? 'Adding...' : 'Plan here'}
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.addAnotherButton, { borderColor: colors.cardBorder }]}
              onPress={onAdd}
              disabled={isAddDisabled}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`Add another ${mealType.label}`}
              accessibilityState={{ disabled: isAddDisabled }}
            >
              <Ionicons name="add" size={16} color={colors.actionText} /><Text style={{ color: colors.actionText }}>Add</Text>
            </TouchableOpacity>
          ))}
        </RNView>
      )}
    </RNView>
  );
}

export default function PlannerScreen() {
  const generation = useRecipeOwnerGeneration();
  return <PlannerScreenContent key={generation} />;
}

function PlannerScreenContent() {
  const [mealTypeDate, setMealTypeDate] = useState<Date | null>(null);
  const headerHeight = useHeaderHeight();
  const router = useRouter();
  const {
    date: requestedDateParam,
    recipeId: requestedRecipeParam,
    servings: requestedServings,
  } = useLocalSearchParams<{
    date?: string | string[];
    recipeId?: string | string[];
    servings?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const pinnedScale = Math.min(fontScale * useContext(TextScaleContext), PINNED_TEXT_SCALE);
  const endPadding = useTabScrollEndPadding(spacing.xl);
  const colors = useColors();
  const { isSignedIn, isLoaded, userId, sessionId } = useAuth();

  const weekScroll = useRef<ScrollView>(null);
  const tabScroll = useTabScrollToTop('planner', weekScroll);
  const dayPositions = useRef<Record<string, number>>({});
  const scrollSize = useRef({ height: 0, contentHeight: 0 });
  const pendingScrollDate = useRef<string | null>(null);
  const scrollToRequestedDay = () => {
    if (!weekPlan || isLoading) return;
    const date = pendingScrollDate.current;
    if (date && dayPositions.current[date] !== undefined) {
      // Near the start, retain the week navigation below the expanded title.
      // Fabric needs scrollToOverflowEnabled to honor the negative automatic inset.
      const requestedY = dayPositions.current[date] < headerHeight ? -headerHeight : dayPositions.current[date] - headerHeight;
      // Overflow is needed only for the top inset; keep late-week targets inside the list.
      const maxY = Math.max(0, scrollSize.current.contentHeight - scrollSize.current.height + insets.bottom);
      const y = scrollSize.current.height && scrollSize.current.contentHeight ? Math.min(requestedY, maxY) : requestedY;
      weekScroll.current?.scrollTo({ y, animated: false });
    }
  };

  // Current week and selected day
  const [currentWeekStart, setCurrentWeekStart] = useState(() => getWeekStart(new Date()));
  const [selectedDate, setSelectedDate] = useState(() => new Date());

  // This week opens on today; the days already gone wait behind one row.
  const [showEarlier, setShowEarlier] = useState(false);
  const today = useToday();
  const todayStr = formatDateForApi(today);
  const isThisWeek = formatDateForApi(getWeekStart(today)) === formatDateForApi(currentWeekStart);

  // Modal state
  const [pickerVisible, setPickerVisible] = useState(false);
  const [selectedMealType, setSelectedMealType] = useState<MealType>('dinner');
  const [addingMealType, setAddingMealType] = useState<MealType | null>(null);

  const requestedRecipeId = useMemo(
    () => parsePlannerRecipeParam(
      Array.isArray(requestedRecipeParam) ? requestedRecipeParam[0] : requestedRecipeParam,
    ),
    [requestedRecipeParam],
  );
  const {
    data: requestedRecipe,
    isLoading: isRequestedRecipeLoading,
    isError: isRequestedRecipeError,
    isRefetching: isRequestedRecipeRetrying,
    refetch: refetchRequestedRecipe,
  } = useRecipe(requestedRecipeId ?? '', isSignedIn === true && !!requestedRecipeId);
  const handoffRecipe = useMemo<MealPlanRecipe | null>(() => {
    if (!requestedRecipe) return null;
    return {
      id: requestedRecipe.id,
      title: requestedRecipe.extracted.title || 'Untitled recipe',
      thumbnail_url: requestedRecipe.thumbnail_url,
      review_state: requestedRecipe.review_state,
      servings: Number.isInteger(Number(requestedServings)) && Number(requestedServings) > 0 ? Number(requestedServings) : requestedRecipe.extracted.servings,
    };
  }, [requestedRecipe, requestedServings]);
  const requestedRecipeHasBlockingError = isRequestedRecipeError && !handoffRecipe;
  const requestedRecipeHandoffIsLoading = !!requestedRecipeId
    && (!isLoaded || isRequestedRecipeLoading);
  const requestedRecipeIsPending = !!requestedRecipeId
    && !handoffRecipe
    && (!isLoaded || isRequestedRecipeLoading || isRequestedRecipeRetrying);

  useEffect(() => {
    const requestedDate = parsePlannerDateParam(
      Array.isArray(requestedDateParam) ? requestedDateParam[0] : requestedDateParam,
    );
    if (!requestedDate) return;

    const requestedWeek = getWeekStart(requestedDate);
    const sameWeek = formatDateForApi(requestedWeek) === formatDateForApi(currentWeekStart);
    if (!sameWeek) dayPositions.current = {};
    pendingScrollDate.current = formatDateForApi(requestedDate);
    setShowEarlier(formatDateForApi(requestedWeek) === formatDateForApi(getWeekStart(new Date()))
      && formatDateForApi(requestedDate) < formatDateForApi(new Date()));
    if (sameWeek) scrollToRequestedDay();
    else setCurrentWeekStart(requestedWeek);
    setSelectedDate(requestedDate);
  }, [requestedDateParam]);

  // Fetch week data
  const weekOfStr = formatDateForApi(currentWeekStart);
  const { data: weekPlan, isLoading, isError: weekError, errorUpdateCount, isFetching, refetch } = useMealPlanWeek(
    weekOfStr, isLoaded && isSignedIn === true,
  );
  const isError = loadFailed({ isError: weekError, isLoading, errorUpdateCount });
  const { isPullRefreshing, onPullRefresh } = usePullToRefresh(refetch);

  // Native-stack reports the expanded header after the first content layout.
  // Keep the requested heading aligned through that update; a drag ends the handoff.
  useEffect(() => { scrollToRequestedDay(); }, [headerHeight, weekPlan, isLoading]);

  // Mutations
  const addMeal = useAddMeal();
  const updateMeal = useUpdateMeal();
  const [changingMeal, setChangingMeal] = useState<MealPlanEntry | null>(null);
  const [reviewVisible, setReviewVisible] = useState(false);
  const [reviewMutationId, setReviewMutationId] = useState('');
  const [reviewAdding, setReviewAdding] = useState(false);
  const pendingReview = useRef<Parameters<ReturnType<typeof useAddPlanToGrocery>['mutateAsync']>[0] | null>(null);
  const reviewAccount = `${userId ?? ''}:${sessionId ?? ''}`;
  const reviewOwner = useRef(reviewAccount);
  if (reviewOwner.current !== reviewAccount) { pendingReview.current = null; reviewOwner.current = reviewAccount; }
  const days = shoppingDays(currentWeekStart, today);
  // Set when the sheet opens, so midnight or another week can't change what is being reviewed.
  const [reviewDays, setReviewDays] = useState({ start: '', end: '', label: '' });
  const review = useQuery({
    // One read per opening: the list and the plan can both have changed since the last look.
    queryKey: [...mealPlanKeys.review(reviewDays.start), reviewAccount, reviewMutationId],
    queryFn: () => api.previewMealPlanGroceries(reviewDays.start, reviewDays.end),
    enabled: reviewVisible && isSignedIn === true && reviewDays.start !== '',
    staleTime: 0, refetchOnMount: 'always',
  });
  useEffect(() => { setReviewVisible(false); setReviewAdding(false); }, [reviewAccount]);
  const reviewData = pendingReview.current?.review?.review ?? review.data;
  const deleteMeal = useDeleteMeal();
  const addToGrocery = useAddPlanToGrocery();


  // Get week dates for the day strip
  const weekDates = useMemo(() => {
    const dates: Date[] = [];
    for (let i = 0; i < 7; i++) {
      dates.push(
        new Date(currentWeekStart.getFullYear(), currentWeekStart.getMonth(), currentWeekStart.getDate() + i)
      );
    }
    return dates;
  }, [currentWeekStart]);

  // Get meals for the selected day
  const selectedDayMeals = useMemo(() => {
    if (!weekPlan) return null;
    const dateStr = formatDateForApi(selectedDate);
    return weekPlan.days.find((d) => d.date === dateStr) || null;
  }, [weekPlan, selectedDate]);

  // Navigate between weeks
  const goToPrevWeek = useCallback(() => {
    pendingScrollDate.current = null;
    lightHaptic();
    const newStart = new Date(
      currentWeekStart.getFullYear(),
      currentWeekStart.getMonth(),
      currentWeekStart.getDate() - 7
    );
    setCurrentWeekStart(newStart);
    setSelectedDate(newStart);
  }, [currentWeekStart]);

  const goToNextWeek = useCallback(() => {
    pendingScrollDate.current = null;
    lightHaptic();
    const newStart = new Date(
      currentWeekStart.getFullYear(),
      currentWeekStart.getMonth(),
      currentWeekStart.getDate() + 7
    );
    setCurrentWeekStart(newStart);
    setSelectedDate(newStart);
  }, [currentWeekStart]);

  const goToToday = useCallback(() => {
    lightHaptic();
    // Folding the earlier days moves today up: wait for its new place instead of scrolling to the old one.
    if (showEarlier) dayPositions.current = {};
    setShowEarlier(false);
    const today = new Date();
    const target = formatDateForApi(today);
    if (formatDateForApi(getWeekStart(today)) === weekOfStr && dayPositions.current[target] !== undefined) {
      pendingScrollDate.current = target;
      scrollToRequestedDay();
    } else {
      dayPositions.current = {};
      pendingScrollDate.current = target;
    }
    setCurrentWeekStart(getWeekStart(today));
    setSelectedDate(today);
  }, [showEarlier, weekOfStr, headerHeight, weekPlan, isLoading, insets.bottom]);

  // A second tap can land before the first has disabled the buttons.
  const mealWrite = useRef(false);

  const addRecipeToMeal = useCallback(
    async (recipe: MealPlanRecipe, mealType: MealType, date = selectedDate) => {
      if (mealWrite.current) return;
      mealWrite.current = true;
      setAddingMealType(mealType);
      try {
        await addMeal.mutateAsync(buildMealPlanEntry(
          recipe,
          formatDateForApi(date),
          mealType,
        ));
        successHaptic();
        if (requestedRecipeId) {
          router.replace(appRoutes.plannerDate(formatDateForApi(date)));
        }
      } catch (error) {
        if (error instanceof CaptureAccountChangedError) return;
        // User-facing alert is sufficient
        Alert.alert('Couldn’t add to meal plan', 'This recipe wasn’t added. Please try again.');
      } finally {
        mealWrite.current = false;
        setAddingMealType(null);
      }
    },
    [addMeal, requestedRecipeId, router, selectedDate],
  );

  // Add the handed-off recipe directly, or open the normal recipe picker.
  const handleAddMeal = useCallback((mealType: MealType, date = selectedDate) => {
    setSelectedDate(date);
    lightHaptic();
    if (handoffRecipe) {
      void addRecipeToMeal(handoffRecipe, mealType, date);
      return;
    }
    setSelectedMealType(mealType);
    setPickerVisible(true);
  }, [addRecipeToMeal, handoffRecipe, selectedDate]);

  // Handle recipe selection from picker
  const handleRecipeSelected = useCallback(
    (recipe: RecipeListItem) => {
      setPickerVisible(false);
      void addRecipeToMeal(recipe, selectedMealType);
    },
    [addRecipeToMeal, selectedMealType],
  );

  const dismissRequestedRecipe = useCallback(() => {
    router.replace(appRoutes.plannerDate(formatDateForApi(selectedDate)));
  }, [router, selectedDate]);

  const removeMeal = async (entryId: string) => {
    if (mealWrite.current) return;
    mealWrite.current = true;
    try {
      await deleteMeal.mutateAsync(entryId);
      setChangingMeal(current => current?.id === entryId ? null : current);
      successHaptic();
      showToast({ message: 'Removed from your plan. Groceries you added for it stay on your list.', tone: 'success', actionLabel: 'View list', onAction: () => router.push('/(tabs)/grocery') });
    } catch (error) {
      // Signed out or switched meanwhile: it's no longer this person's plan to say anything about.
      if (error instanceof CaptureAccountChangedError) return;
      // The meal is back in the list by now, so say why.
      Alert.alert('Couldn’t remove this meal', 'It’s still in your plan. Check your connection and try again.', [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Try again', onPress: () => { void removeMeal(entryId); } },
      ]);
    } finally {
      mealWrite.current = false;
    }
  };

  const changeMeal = async (update: PlannedMealUpdate) => {
    const entry = changingMeal;
    if (!entry || mealWrite.current) return;
    mealWrite.current = true;
    try {
      await updateMeal.mutateAsync({ entryId: entry.id, update });
      setChangingMeal(current => current?.id === entry.id ? null : current);
      successHaptic();
      // It may have left the week on screen, so say where it went.
      if (update.date || update.meal_type) {
        const day = update.date ?? entry.date, meal = MEAL_TYPES.find(({ type }) => type === (update.meal_type ?? entry.meal_type))!.label.toLowerCase();
        showToast({ message: `Moved to ${formatFullDayLabel(parseDateFromApi(day))}, ${meal}`, tone: 'success' });
      }
    } catch (error) {
      if (error instanceof CaptureAccountChangedError) return;
      Alert.alert('Couldn’t change this meal', 'Your plan wasn’t changed. Check your connection and try again.');
    } finally {
      mealWrite.current = false;
    }
  };

  // Handle adding to grocery
  const handleAddToGrocery = () => {
    if (!pendingReview.current) {
      const now = new Date();
      const current = shoppingDays(currentWeekStart, now);
      // Left open past the end of the week: there is nothing here to shop for any more.
      if (!current) { goToToday(); return; }
      setReviewDays({ start: formatDateForApi(current.start), end: formatDateForApi(current.end), label: shoppingDaysLabel(current, now) });
      setReviewMutationId(Crypto.randomUUID());
    }
    setReviewVisible(true);
  };
  const confirmGroceries = async (skip: number[]) => {
    if (!reviewData || reviewAdding) return;
    setReviewAdding(true);
    const owner = reviewAccount;
    try {
      pendingReview.current ??= { startDate: reviewDays.start, endDate: reviewDays.end, review: {
        preview_token: reviewData.preview_token, mutation_id: reviewMutationId, list_id: reviewData.list_id, review: reviewData, skip, only_missing: true,
      } };
      await addToGrocery.mutateAsync(pendingReview.current);
      if (reviewOwner.current !== owner) return;
      pendingReview.current = null;
      setReviewVisible(false); successHaptic();
      showToast({ message: 'Added to your grocery list', tone: 'success', actionLabel: 'View list', onAction: () => router.push('/(tabs)/grocery') });
    } catch (error: any) {
      if (reviewOwner.current !== owner) return;
      if (error?.response?.status === 409) Alert.alert('Review needed', error.response.data?.detail ?? 'Your plan or household changed.', [
        { text: 'Keep previous request', style: 'cancel' },
        { text: 'Review current list', onPress: () => { pendingReview.current = null; setReviewMutationId(Crypto.randomUUID()); } },
      ]);
      else if (error?.response?.status === 400) {
        pendingReview.current = null;
        setReviewMutationId(Crypto.randomUUID());
        Alert.alert('Couldn’t add groceries', error.response.data?.detail ?? 'Review the groceries and try again.');
      } else Alert.alert('Couldn’t reach your list', 'Your choices are kept. Try again when you’re connected. Nothing is added twice.');
    }
    finally { if (reviewOwner.current === owner) setReviewAdding(false); }
  };

  // View recipe detail
  const handleViewRecipe = useCallback(
    // Meals planned before servings could be changed have none of their own, and open as the recipe is, like their groceries.
    (entry: MealPlanEntry) => {
      router.push(appRoutes.plannedRecipe(entry.recipe_id, entry.planned_servings));
    },
    [router]
  );

  // Format week range for header
  const weekRangeLabel = useMemo(() => {
    const end = new Date(
      currentWeekStart.getFullYear(),
      currentWeekStart.getMonth(),
      currentWeekStart.getDate() + 6
    );
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (currentWeekStart.getMonth() === end.getMonth()) {
      return `${months[currentWeekStart.getMonth()]} ${currentWeekStart.getDate()} – ${end.getDate()}`;
    }
    return `${months[currentWeekStart.getMonth()]} ${currentWeekStart.getDate()} – ${months[end.getMonth()]} ${end.getDate()}`;
  }, [currentWeekStart]);

  const earlierDays = isThisWeek ? weekDates.filter(date => formatDateForApi(date) < todayStr) : [];
  const mealsOn = (date: Date) => {
    const day = weekPlan?.days.find(value => value.date === formatDateForApi(date));
    return day ? MEAL_TYPES.reduce((total, { type }) => total + (day[type]?.length ?? 0), 0) : 0;
  };
  const earlierMeals = earlierDays.reduce((total, date) => total + mealsOn(date), 0);
  const shownDays = showEarlier ? weekDates : weekDates.filter(date => !earlierDays.includes(date));
  const mealsToShopFor = days ? weekDates.filter(date => formatDateForApi(date) >= formatDateForApi(days.start)).reduce((total, date) => total + mealsOn(date), 0) : 0;
  const daysLabel = days ? shoppingDaysLabel(days, today) : '';
  // An addition that lost its connection can be finished from any week.
  const unfinished = pendingReview.current !== null;
  const shopsThisWeek = unfinished || days !== null;
  const showGroceries = shopsThisWeek && (unfinished || Boolean(weekPlan));
  // Ask is always here, so nothing floats over a meal. A week that has passed has nothing to shop for, and only Ask.
  const showDock = isSignedIn === true;
  // On a narrow phone or in larger text Ask is only its sparkles and the cart gives up its room, so the days always fit.
  const tightDock = shopsThisWeek && width < 152 + 193 * pinnedScale;
  const canShop = unfinished || mealsToShopFor > 0;
  const dockLabel = unfinished ? `Finish adding, ${reviewDays.label}` : canShop ? `Add groceries, ${daysLabel}` : `No meals to shop for, ${daysLabel}`;

  // The bar's height lifts the cook timer and toasts while Plan is on screen.
  const dockHeight = useRef(0);
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    reportScreenDock(focused, showDock ? dockHeight.current : 0);
    return () => { focused.current = false; reportScreenDock(focused, 0); };
  }, [showDock]));

  // Auth check
  if (isLoaded && !isSignedIn) {
    return (
      <>
        <ScrollView
          ref={weekScroll}
          {...tabScroll}
          contentInsetAdjustmentBehavior="automatic"
          style={[styles.signedOutScroll, { backgroundColor: colors.background }]}
          contentContainerStyle={[
            styles.signedOutContent,
            {
              paddingBottom: endPadding,
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <RNView
            style={[
              styles.signedOutHero,
              { backgroundColor: colors.backgroundElevated, borderColor: colors.cardBorder },
            ]}
          >
            <RNView style={[styles.signedOutHeroIcon, { backgroundColor: colors.tint + '15' }]}>
              <Ionicons name="calendar-outline" size={30} color={colors.actionText} />
            </RNView>
            <Text style={[styles.signedOutEyebrow, { color: colors.actionText }]}>Meal planning preview</Text>
            <Text style={[styles.signedOutTitle, { color: colors.text }]}>Plan the week before dinner feels urgent.</Text>
            <Text style={[styles.signedOutSubtitle, { color: colors.textSecondary }]}>
              Sign in to map recipes across breakfast, lunch, dinner, and snacks — then send the whole week to your grocery list.
            </Text>
          </RNView>

          <SignInBanner message="Sign in to plan your meals for the week" style={{ marginBottom: 0 }} />

          <RNView
            style={[
              styles.previewPlannerCard,
              { backgroundColor: 'transparent' },
            ]}
          >
            <RNView style={styles.previewPlannerHeader}>
              <RNView>
                <Text style={[styles.previewPlannerKicker, { color: colors.textMuted }]}>This week</Text>
                <Text style={[styles.previewPlannerTitle, { color: colors.text }]}>A calmer meal board</Text>
              </RNView>
              <RNView style={[styles.previewTodayBadge, { backgroundColor: colors.tint + '15' }]}>
                <Text style={[styles.previewTodayText, { color: colors.actionText }]}>Today</Text>
              </RNView>
            </RNView>

            <RNView style={styles.previewDayRow}>
              {weekDates.map((date) => {
                const label = formatDayLabel(date);
                const today = isToday(date);
                return (
                  <RNView
                    key={date.toISOString()}
                    style={[
                      styles.previewDayPill,
                      {
                        backgroundColor: today ? colors.tint : colors.backgroundSecondary,
                        borderColor: today ? colors.tint : colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.previewDayText, { color: today ? colors.onTint : colors.textMuted }]}>
                      {label.day}
                    </Text>
                    <Text style={[styles.previewDayNumber, { color: today ? colors.onTint : colors.text }]}>
                      {label.number}
                    </Text>
                  </RNView>
                );
              })}
            </RNView>

            <RNView style={styles.previewMealStack}>
              {PLANNER_PREVIEW_MEALS.map((meal) => (
                <RNView
                  key={meal.label}
                  style={[
                    styles.previewMealRow,
                    { backgroundColor: colors.backgroundSecondary, borderColor: colors.border },
                  ]}
                >
                  <RNView style={[styles.previewMealIcon, { backgroundColor: colors.tint + '15' }]}>
                    <Ionicons name={meal.icon} size={18} color={colors.actionText} />
                  </RNView>
                  <RNView style={styles.previewMealCopy}>
                    <Text style={[styles.previewMealLabel, { color: colors.textMuted }]}>{meal.label}</Text>
                    <Text style={[styles.previewMealTitle, { color: colors.text }]}>{meal.title}</Text>
                    <Text style={[styles.previewMealDetail, { color: colors.textSecondary }]}>{meal.detail}</Text>
                  </RNView>
                </RNView>
              ))}
            </RNView>

            <RNView style={[styles.previewGroceryCallout, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="cart-outline" size={20} color={colors.accent} />
              <Text style={[styles.previewGroceryText, { color: colors.text }]}>
                Add every planned recipe to groceries in one tap after you sign in.
              </Text>
            </RNView>
          </RNView>
        </ScrollView>
      </>
    );
  }

  return (
    <>
      {/* Day Content */}
      <ScrollView ref={weekScroll}
          {...tabScroll}
          onLayout={event => { scrollSize.current.height = event.nativeEvent.layout.height; scrollToRequestedDay(); }}
          onContentSizeChange={(_width, height) => { scrollSize.current.contentHeight = height; scrollToRequestedDay(); }}
          onScrollBeginDrag={event => { tabScroll.onScrollBeginDrag(event); pendingScrollDate.current = null; }}
          onScrollToTop={() => { pendingScrollDate.current = null; }}
          contentInsetAdjustmentBehavior="automatic"
        style={[styles.content, { backgroundColor: colors.groupedBackground }]}
        contentContainerStyle={[styles.contentContainer, { paddingBottom: endPadding }]}
        refreshControl={
          <RefreshControl
            refreshing={isPullRefreshing}
            onRefresh={onPullRefresh}
            tintColor={colors.tint}
          />
        }
        showsVerticalScrollIndicator={false}
      >
      {/* Week Navigation Header */}
      <RNView style={styles.weekHeader}>
        <TouchableOpacity onPress={goToPrevWeek} accessibilityRole="button" accessibilityLabel="Previous week" style={styles.weekNavButton}>
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>

        <TouchableOpacity onPress={goToToday} accessibilityRole="button"
          accessibilityLabel={isThisWeek ? `This week, ${weekRangeLabel}. Go to today` : `${weekRangeLabel}. Go to today`} style={styles.weekLabelContainer}>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.weekLabel, { color: colors.text }]}>{weekRangeLabel}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.todayButtonText, { color: isThisWeek ? colors.textSecondary : colors.actionText }]}>
            {isThisWeek ? 'This week' : 'Back to today'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={goToNextWeek} accessibilityRole="button" accessibilityLabel="Next week" style={styles.weekNavButton}>
          <Ionicons name="chevron-forward" size={24} color={colors.text} />
        </TouchableOpacity>
      </RNView>

        {requestedRecipeId && (
          <PlannerRecipeHandoffCard
            title={handoffRecipe?.title}
            thumbnailUrl={handoffRecipe?.thumbnail_url}
            reviewState={handoffRecipe?.review_state}
            isLoading={requestedRecipeHandoffIsLoading}
            hasError={requestedRecipeHasBlockingError}
            isRetrying={isRequestedRecipeRetrying}
            onRetry={() => { void refetchRequestedRecipe(); }}
            onDismiss={dismissRequestedRecipe}
          />
        )}

        {isError && (
          <RNView style={styles.loadingContainer} accessibilityRole="alert">
            <Text style={[styles.loadingText, { color: colors.text }]}>
              {weekPlan ? 'Couldn’t refresh your meal plan' : 'Couldn’t load your meal plan'}
            </Text>
            <Text style={[styles.loadingText, { color: colors.textMuted }]}>
              {weekPlan ? 'Your last loaded meals are still shown below.' : 'Check your connection and try again.'}
            </Text>
            <Button title={isFetching ? 'Trying again…' : 'Try again'}
              disabled={isFetching} onPress={() => { void refetch(); }} />
          </RNView>
        )}
        {(isLoading || !isLoaded) && !weekPlan && !isError ? (
          <RNView style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.actionText} />
            <Text style={[styles.loadingText, { color: colors.textMuted }]}>
              Loading meal plan...
            </Text>
          </RNView>
        ) : !weekPlan && isError ? null : (
          <>
            {earlierDays.length > 0 && <TouchableOpacity onPress={() => { lightHaptic(); setShowEarlier(open => !open); }}
              accessibilityRole="button" accessibilityLabel={`Earlier this week${earlierMeals > 0 ? `, ${earlierMeals} ${earlierMeals === 1 ? 'meal' : 'meals'}` : ''}`} accessibilityState={{ expanded: showEarlier }} style={styles.earlierRow}>
              <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.earlierText, { color: colors.textSecondary }]}>
                {fontScale >= 1.35 ? 'Earlier' : 'Earlier this week'}{earlierMeals > 0 ? ` · ${earlierMeals} ${earlierMeals === 1 ? 'meal' : 'meals'}` : ''}
              </Text>
              <Ionicons name={showEarlier ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
            </TouchableOpacity>}
            {shownDays.map(date => {
              const dateStr = formatDateForApi(date);
              const day = weekPlan?.days.find(value => value.date === dateStr);
              const adding = Boolean(addingMealType) && dateStr === formatDateForApi(selectedDate);
              return <RNView key={dateStr} style={styles.day} onLayout={event => { dayPositions.current[dateStr] = event.nativeEvent.layout.y; scrollToRequestedDay(); }}>
                <RNView style={styles.dayHeader}>
                  <Text accessibilityRole="header" accessibilityLabel={dateStr === todayStr ? `Today, ${formatFullDayLabel(date)}` : undefined}
                    style={[styles.dayTitle, { color: colors.text }]}>
                    {dateStr === todayStr && <Text style={[styles.dayTitle, { color: colors.actionText }]}>Today  </Text>}{formatFullDayLabel(date).replace(/ (\d+)$/, '\u00a0$1')}
                  </Text>
                  <TouchableOpacity style={styles.addMealButton} accessibilityRole="button" accessibilityLabel={`Add meal for ${formatFullDayLabel(date)}`}
                    accessibilityState={{ busy: adding, disabled: addMeal.isPending || requestedRecipeIsPending }}
                    disabled={addMeal.isPending || requestedRecipeIsPending} onPress={() => {
                      const actions = MEAL_TYPES.map(meal => ({ text: meal.label, onPress: () => handleAddMeal(meal.type, date) }));
                      if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: 'Meal type', options: [...actions.map(action => action.text), 'Cancel'], cancelButtonIndex: actions.length }, index => actions[index]?.onPress());
                      else setMealTypeDate(date);
                    }}>
                    {adding ? <ActivityIndicator size="small" color={colors.actionText} /> : <Ionicons name="add" size={20} color={colors.actionText} />}
                    <Text style={[styles.addMealText, { color: colors.actionText }]}>Add</Text>
                  </TouchableOpacity>
                </RNView>
                {mealsOn(date) === 0 ? <Text style={[styles.nothingPlanned, { color: colors.textSecondary }]}>Nothing planned</Text>
                  : <RNView style={[styles.dayMeals, { backgroundColor: colors.backgroundElevated }]}>
                    {MEAL_TYPES.map(mealType => <MealSlot entriesOnly key={mealType.type} mealType={mealType}
                      entries={day?.[mealType.type] || []} colors={colors}
                      onAdd={() => handleAddMeal(mealType.type, date)} onChange={setChangingMeal} onViewRecipe={handleViewRecipe}
                      pendingRecipeTitle={handoffRecipe?.title}
                      isAdding={addingMealType === mealType.type && adding}
                      isAddDisabled={addMeal.isPending || requestedRecipeIsPending} />)}
                  </RNView>}
              </RNView>;
            })}
          </>
        )}
      </ScrollView>

      {/* Always in reach, however long the week is. */}
      {showDock && <RNView style={[styles.dock, { backgroundColor: colors.groupedBackground, borderTopColor: colors.hairline }]}
        nativeID="plan-dock" onLayout={event => { dockHeight.current = event.nativeEvent.layout.height; if (focused.current) reportScreenDock(focused, dockHeight.current); }}>
        {/* While the week loads, Ask keeps its place at the end and the groceries button's room stays empty. */}
        {showGroceries ? <TouchableOpacity
          style={[styles.groceryButton, { backgroundColor: canShop ? colors.tint : colors.surface2 }]}
          onPress={handleAddToGrocery}
          accessibilityRole="button"
          accessibilityLabel={spokenDays(dockLabel)}
          accessibilityState={{ disabled: addToGrocery.isPending || !canShop, busy: addToGrocery.isPending }}
          disabled={addToGrocery.isPending || !canShop}
          activeOpacity={0.8}
        >
          {addToGrocery.isPending ? (
            <ActivityIndicator size="small" color={colors.onTint} />
          ) : (
            <>
              {!tightDock && <Ionicons name="cart-outline" size={20} color={canShop ? colors.onTint : colors.textSecondary} />}
              <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.groceryButtonText, { flexShrink: 1, textAlign: 'center', color: canShop ? colors.onTint : colors.textSecondary }]}>
                {dockLabel}
              </Text>
            </>
          )}
        </TouchableOpacity> : shopsThisWeek && <RNView style={styles.groceryButton} />}
        <AskBarButton onPress={openAskHafa} iconOnly={tightDock} fill={!shopsThisWeek} />
      </RNView>}

      <Modal visible={mealTypeDate !== null} onRequestClose={() => setMealTypeDate(null)} animationType="slide" presentationStyle="pageSheet">
        <View style={{ flex: 1, padding: 16, gap: 8 }}>
          <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 28 }}>Meal type</Text>
          {MEAL_TYPES.map(meal => <TouchableOpacity key={meal.type} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center' }}
            onPress={() => { const date = mealTypeDate; setMealTypeDate(null); if (date) handleAddMeal(meal.type, date); }}><Text>{meal.label}</Text></TouchableOpacity>)}
          <Button title="Cancel" variant="secondary" onPress={() => setMealTypeDate(null)} />
        </View>
      </Modal>
      <PlannedMealSheet entry={changingMeal} meals={MEAL_TYPES} saving={updateMeal.isPending || deleteMeal.isPending} onClose={() => setChangingMeal(null)}
        onSave={update => { void changeMeal(update); }} onRemove={() => { if (changingMeal) void removeMeal(changingMeal.id); }} />
      <PlanGroceryReview visible={reviewVisible} days={reviewDays.label} review={reviewData}
        pendingSkip={pendingReview.current?.review?.skip ?? null}
        isError={review.isError && !pendingReview.current} canConfirm={Boolean(pendingReview.current) || !(review.isFetching || review.isError)}
        isAdding={reviewAdding} onRetry={() => { void review.refetch(); }}
        onConfirm={skip => { void confirmGroceries(skip); }} onClose={() => setReviewVisible(false)} />
      {/* Recipe Picker Modal */}
      <RecipePickerModal
        visible={pickerVisible}
        onClose={() => setPickerVisible(false)}
        onSelect={handleRecipeSelected}
        title={`Add ${selectedMealType}`}
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  signedOutScroll: {
    flex: 1,
  },
  signedOutContent: {
    padding: layout.margin,
    paddingTop: layout.underHeader,
    gap: spacing.lg,
  },
  signedOutHero: {
    padding: spacing.xl,
    borderRadius: radius.xxl,
    borderWidth: 0,
  },
  signedOutHeroIcon: {
    width: 62,
    height: 62,
    borderRadius: radius.xl,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  signedOutEyebrow: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.sm,
  },
  signedOutTitle: {
    fontSize: fontSize.xxxl,
    fontFamily: fontFamily.display,
    lineHeight: 42,
    marginBottom: spacing.md,
  },
  signedOutSubtitle: {
    fontSize: fontSize.md,
    lineHeight: 23,
  },
  previewPlannerCard: {
    padding: 16,
    borderRadius: radius.xxl,
    borderWidth: 0,
  },
  previewPlannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.lg,
  },
  previewPlannerKicker: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
    marginBottom: 3,
  },
  previewPlannerTitle: {
    fontSize: fontSize.xl,
    fontFamily: fontFamily.displaySemibold,
  },
  previewTodayBadge: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
  },
  previewTodayText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  previewDayRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.lg,
  },
  previewDayPill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 58,
    borderRadius: radius.lg,
    borderWidth: 0,
  },
  previewDayText: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  previewDayNumber: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
    marginTop: 2,
  },
  previewMealStack: {
    gap: spacing.sm,
  },
  previewMealRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 0,
  },
  previewMealIcon: {
    width: 42,
    height: 42,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  previewMealCopy: {
    flex: 1,
  },
  previewMealLabel: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
    marginBottom: 2,
  },
  previewMealTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.bold,
  },
  previewMealDetail: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  previewGroceryCallout: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.lg,
    marginTop: spacing.md,
  },
  previewGroceryText: {
    flex: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    lineHeight: 19,
  },
  weekHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  weekNavButton: {
    minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center',
  },
  weekLabelContainer: {
    justifyContent: 'center',
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    minHeight: 44,
  },
  weekLabel: {
    flexShrink: 1,
    textAlign: 'center',
    lineHeight: 22,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  todayButtonText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: fontWeight.medium,
  },
  dayStrip: {
    flexGrow: 1,
    gap: spacing.xs,
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderBottomWidth: 1,
  },
  dayPill: {
    alignItems: 'center',
    justifyContent: 'center',
    width: Math.max(44, DAY_WIDTH),
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  dayPillLabel: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  dayPillNumber: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    marginTop: 2,
  },
  todayDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    marginTop: 4,
  },
  content: {
    flex: 1,
  },
  contentContainer: {
    paddingHorizontal: layout.margin,
    paddingTop: layout.underHeader,
    paddingBottom: spacing.xl,
  },
  earlierRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, minHeight: 44, marginBottom: spacing.sm },
  earlierText: { flexShrink: 1, fontSize: 15, lineHeight: 20 },
  day: { marginBottom: spacing.lg },
  dayHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.sm },
  dayMeals: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 8 },
  nothingPlanned: { fontSize: 15, lineHeight: 20 },
  dayTitle: {
    flexShrink: 1,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    fontFamily: fontFamily.display, lineHeight: 25,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl * 2,
  },
  loadingText: {
    marginTop: spacing.md,
    fontSize: fontSize.md,
  },
  mealSlot: {
    marginBottom: 0,
  },
  mealSlotHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  mealIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.xs,
  },
  mealLabel: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  addMealButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    minHeight: 44,
    paddingVertical: 8,
    borderRadius: 0,
    borderWidth: 0,
    gap: spacing.xs,
  },
  addMealText: {
    flexShrink: 1,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: fontWeight.medium,
  },
  mealEntries: {},
  mealCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  mealThumbnail: {
    width: 44,
    height: 44,
    borderRadius: 8,
  },
  mealCardContent: {
    flex: 1,
    marginLeft: spacing.sm,
    marginRight: spacing.sm,
  },
  mealCardTitle: {
    fontSize: 16, lineHeight: 21, fontFamily: fontFamily.semibold,
  },
  mealCardRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  mealCardLabel: { fontSize: 15, lineHeight: 20 },
  mealServings: { minHeight: 44, minWidth: 44, justifyContent: 'center', flexShrink: 0 },
  mealCardNotes: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 4,
  },
  removeMealButton: {
    minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center',
  },
  addAnotherButton: {
    minHeight: 44, flexDirection: 'row', gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  planHereButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 0,
  },
  planHereText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  dock: { flexDirection: 'row', gap: 8, paddingHorizontal: layout.margin, paddingVertical: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
  groceryButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    minHeight: 50,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  groceryButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
