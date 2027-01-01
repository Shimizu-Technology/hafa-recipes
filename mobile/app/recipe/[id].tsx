import { captureUsageAction } from '@/lib/usageAnalytics';
import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { RecipeIngredientGroup } from '@/components/RecipeIngredientGroup';
import { RecipeCopyAction } from '@/components/RecipeCopyAction';
import { RecipeDetailAction, RecipeDetailRow } from '@/components/RecipeDetailRow';
import { formatIngredientsCopyText, formatStepsCopyText } from '@/lib/recipeCopy';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { OfflineRecipeControl } from '@/components/OfflineRecipeControl';
import { guestRecipeIntent, type GuestRecipeAction } from '@/lib/guestRecipeIntent';
import { getIngredientAmount, getCookingNotes } from '@/lib/recipeTrust';
import { NutritionPanel } from '@/components/NutritionPanel';
import { useNutritionRefresh } from '@/hooks/useNutritionRefresh';
import { useContext, useState, useMemo, useEffect, useRef } from 'react';
import { recipeCost, recipeLoadError, recipeDetailView, recipeFacts, recipeTagLabels } from '@/lib/recipeDetailPresentation';
import { type NutritionBasisId } from '@/lib/nutritionPresentation';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  View as RNView,
  ActivityIndicator,
  ActionSheetIOS,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
  Modal,
  useWindowDimensions,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { cookAmount, countedName, spokenQuantity } from '@/lib/quantityPresentation';

import { Button, Text, TextScaleContext, View, Card, Divider, useColors } from '@/components/Themed';
import { TapOutside } from '@/components/TapOutside';
import { RecipeDetailsReview } from '@/components/RecipeDetailsReview';
import AddIngredientsModal from '@/components/AddIngredientsModal';
import RecipeChatModal from '@/components/RecipeChatModal';
import AddToCollectionModal from '@/components/AddToCollectionModal';
import { RecipeOrganizer } from '@/components/RecipeOrganizer';
import { RecipeHero } from '@/components/RecipeHero';
import { RecipeDetailFrame, RecipeDetailScroll } from '@/components/RecipeDetailChrome';
import { RecipeCookBar } from '@/components/RecipeCookBar';
import { RecipeEquipmentList } from '@/components/RecipeEquipment';
import { usableEquipment } from '@/lib/recipeEquipment';
import { servingsLabel, unscaledSteps } from '@/lib/servingsNote';
import { RecipeMacros } from '@/components/RecipeMacros';
import { macrosAtAGlance } from '@/lib/nutritionPresentation';
import { RecipeDetailPreview } from '@/components/RecipeDetailPreview';
import VersionHistoryModal from '@/components/VersionHistoryModal';
import { SafetyActionModal } from '@/components/SafetyActionModal';
import { ShareRecipeSheet } from '@/components/ShareRecipeSheet';
import { isSharedCopy, recipeCreditLine, SHARED_COPY_PUBLISH_NOTE } from '@/lib/recipeShare';
import { 
  useRecipe, 
  useToggleRecipeSharing,
  useIsRecipeSaved,
  useSaveRecipe,
  useUnsaveRecipe,
  useRecipeNote,
  useDeleteRecipeNote,
  useUpdateRecipeNote,
  useSimilarRecipes,
} from '@/hooks/useRecipes';
import { useRecipeDeletion } from '@/hooks/useRecipeDeletion';
import { useAsyncExtraction } from '@/contexts/ExtractionContext';
import { RecipeListItem } from '@/types/recipe';
import { useAddFromRecipe } from '@/hooks/useGrocery';
import { useCollections, useRecipeCollections } from '@/hooks/useCollections';
import { useRecipeMealPlanEntries } from '@/hooks/useMealPlan';
import { SkeletonSimilarRecipes } from '@/components/Skeleton';
import { formatPublishDisclosure, getPublishDisclosure } from '@/lib/recipePublishing';
import { getRecipeVisibilityPresentation } from '@/lib/recipeVisibilityPresentation';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { getRecipeSourcePresentation } from '@/lib/recipeSource';
import { getSourcePlayback } from '@/lib/sourcePlayback';
import {
  canShowRecipePrimaryAction,
  canOpenRecipeOriginal,
  countUsableInstructions,
  getCookDraftPresentation,
  getRecipeReviewDetails,
  getRecipeReviewLabel,
  isRecipeOwner,
} from '@/lib/recipeReviewPresentation';
import { spacing, fontSize, fontWeight, layout, radius, shadows, fontFamily } from '@/constants/Colors';
import { AllTickedNote } from '@/components/AllTickedNote';
import { useAuth, useUser } from '@clerk/expo';
import { Ingredient } from '@/types/recipe';
import { useScaledServings, scaleIngredient } from '@/hooks/useScaledServings';
import {
  useBlockContributor,
  useCreateSafetyAppeal,
  useCreateSafetyReport,
} from '@/hooks/useCommunitySafety';
import { getSafetyErrorMessage } from '@/lib/communitySafety';
import { collectionsContainingRecipe } from '@/lib/recipeRelationships';
import { appRoutes } from '@/lib/routes';
import type { ReportCategory, SafetyTargetType } from '@/types/communitySafety';
import { RecipeThumbnail } from '@/components/RecipeThumbnail';
import { openRecipeSource } from '@/lib/openRecipeSource';
import { showToast } from '@/lib/toast';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { haptics } from '@/utils/haptics';

type TabType = 'ingredients' | 'steps' | 'nutrition' | 'cost';
type RecipeMenuAction = {
  label: string;
  onPress: () => void;
  destructive?: boolean;
};

/**
 * Similar Recipe Card with proper image error handling
 */
function SimilarRecipeCard({ 
  item, 
  onPress,
  colors,
}: { 
  item: RecipeListItem; 
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  // Wider with larger text, so a long title keeps about the same words on its three lines.
  const width = 176 * Math.min(1.6, useWindowDimensions().fontScale * useContext(TextScaleContext));
  const metaLabel = item.total_time || getRecipeSourcePresentation(item.source_type).label;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      style={[styles.similarCard, { width, backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <RecipeThumbnail
        uri={item.thumbnail_url}
        style={styles.similarImage}
        accessibilityLabel={`${item.title} photo`}
      />
      <RNView style={styles.similarCardContent}>
        <Text 
          style={[styles.similarCardTitle, { color: colors.text }]} 
          numberOfLines={3}
        >
          {item.title}
        </Text>
        {metaLabel ? <Text style={[styles.similarCardMeta, { color: colors.textMuted }]} numberOfLines={1}>
          {metaLabel}
        </Text> : null}
      </RNView>
    </TouchableOpacity>
  );
}

/** Render a complete recipe and its connected cooking actions. */
function RecipeDetailScreenRoute() {
  const generation = useRecipeOwnerGeneration();
  return <RecipeDetailScreenContent key={generation} />;
}

function RecipeDetailScreenContent() {
  const { id, note: openNote } = useLocalSearchParams<{ id: string; note?: string }>();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const titleWidth = useWindowDimensions().width - layout.margin * 2;
  const scaleFontSize = (size: number) => size; // Shared Text applies the app preference.
  const [activeTab, selectTab] = useState<TabType>('ingredients');
  const [checkedIngredients, setCheckedIngredients] = useState<Set<string>>(new Set());
  const [showScale, setShowScale] = useState(false);
  const [showSourceTools, setShowSourceTools] = useState(false);
  const [showRecipeNotes, setShowRecipeNotes] = useState(false);
  const [nutritionBasis, setNutritionBasis] = useState<NutritionBasisId | undefined>();
  const [showRelated, setShowRelated] = useState(false);
  
  const { data: recipe, isLoading, isFetching, isOffline, error, refetch, thumbnailPending, preview } = useRecipe(id);
  const handleDelete = useRecipeDeletion(id, () => router.back());
  const toggleSharingMutation = useToggleRecipeSharing();
  const addToGroceryMutation = useAddFromRecipe(), addingToGrocery = useRef(false);
  const extraction = useAsyncExtraction();
  const [showIngredientPicker, setShowIngredientPicker] = useState(false);
  const [showDetailsReview, setShowDetailsReview] = useState(false);
  const [showChatModal, setShowChatModal] = useState(false);
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [reportTarget, setReportTarget] = useState<SafetyTargetType | null>(null);
  const [showRecipeAppeal, setShowRecipeAppeal] = useState(false);
  const [androidMenuActions, setAndroidMenuActions] = useState<RecipeMenuAction[] | null>(null);
  const { userId, sessionId, isLoaded } = useAuth();
  const activeSession = useRef(sessionId);
  activeSession.current = sessionId;
  const { isRefreshingNutrition, nutritionError, refreshNutrition } = useNutritionRefresh(recipe?.id, recipe?.content_revision, userId, refetch);
  const { user } = useUser();
  const reportMutation = useCreateSafetyReport();
  const appealMutation = useCreateSafetyAppeal();
  const blockMutation = useBlockContributor();
  const { requestPublishing } = usePublishingDisclosure();
  
  useEffect(() => {
    setNutritionBasis(undefined);
  }, [id, recipe?.content_revision]);
  useEffect(() => {
    setShowRelated(false);
    setShowRecipeNotes(false);
    setShowSourceTools(false);
  }, [id]);
  useEffect(() => { setCheckedIngredients(new Set()); }, [id, recipe?.content_revision]);

  // Check if user is admin (from Clerk public metadata)
  const isAdmin = (user?.publicMetadata as any)?.role === 'admin';
  
  // Save/bookmark functionality
  const { data: savedStatus, isLoading: isSavedStatusLoading } = useIsRecipeSaved(id, isLoaded && !!userId);
  const saveMutation = useSaveRecipe();
  const unsaveMutation = useUnsaveRecipe();
  const isSaved = savedStatus?.is_saved ?? false;
  const isSavePending = saveMutation.isPending || unsaveMutation.isPending;
  
  // Personal notes
  const { data: personalNote, isLoading: isNoteLoading } = useRecipeNote(id, !!userId);
  const updateNoteMutation = useUpdateRecipeNote();
  const deleteNoteMutation = useDeleteRecipeNote();

  // Reverse links for the current user's private collection relationships.
  const {
    data: collections,
    isLoading: isCollectionsLoading,
  } = useCollections(!!userId);
  const {
    data: recipeCollectionIds,
    isLoading: isRecipeCollectionsLoading,
  } = useRecipeCollections(id, !!userId);
  const recipeCollections = useMemo(
    () => collectionsContainingRecipe(collections, recipeCollectionIds),
    [collections, recipeCollectionIds],
  );
  const {
    data: recipePlanEntries = [],
    isLoading: isRecipePlanLoading,
    isError: isRecipePlanError,
    isRefetching: isRecipePlanRetrying,
    refetch: refetchRecipePlan,
  } = useRecipeMealPlanEntries(id, !!userId);
  
  // Similar recipes
  const { data: similarRecipes, isLoading: isSimilarLoading } = useSimilarRecipes(id, !!recipe);
  
  // Scaled servings hook - must be called before any early returns
  // Uses default of 1 when recipe isn't loaded yet
  const knownServings = recipe?.extracted?.servings;
  const hasKnownServings = typeof knownServings === 'number' && Number.isFinite(knownServings) && knownServings > 0;
  const originalServings = hasKnownServings ? knownServings : 1;
  const {
    scaledServings,
    setScaledServings,
    resetServings,
    currentServings: storedServings,
    scaleFactor: storedScaleFactor,
    isScaled: hasStoredScale,
  } = useScaledServings(id, originalServings);
  
  const currentServings = hasKnownServings ? storedServings : 1;
  const scaleFactor = hasKnownServings ? storedScaleFactor : 1;
  const isScaled = hasKnownServings && hasStoredScale;
  const costSummary = recipeCost(recipe?.extracted?.totalEstimatedCost, knownServings, scaleFactor);

  const handleSaveNote = async (noteText: string) => {
    try {
      await updateNoteMutation.mutateAsync({ recipeId: id, noteText });
    } catch (error) {
      Alert.alert('Couldn’t save note', 'Your note wasn’t saved. Check your connection and try again.');
      throw error;
    }
  };

  const handleDeleteNote = async () => {
    try {
      await deleteNoteMutation.mutateAsync(id);
      showToast({ message: 'Note deleted', tone: 'success' });
    } catch (error) {
      if (error instanceof CaptureAccountChangedError) return;
      Alert.alert('Couldn’t delete note', 'Your note is still here. Check your connection and try again.');
      throw error;
    }
  };

  // Check if the current user owns this recipe
  const isOwner = isRecipeOwner(recipe);
  const contributorId = recipe?.contributor_id ?? null;
  const contributorName = recipe?.extractor_display_name || 'this contributor';
  
  const hasExternalSource = canOpenRecipeOriginal(recipe?.source_url);
  // Re-extraction requires a fetchable source URL; manual and photo recipes
  // intentionally keep their internal source markers out of user actions.
  const canReExtract = hasExternalSource;

  const handleReExtract = () => {
    if (!recipe || !canReExtract) return;
    
    Alert.alert(
      'Import again?',
      'Håfa reads the source again and updates this recipe. The version you have now stays in Version history.\n\nYou can leave this screen. The import keeps going.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Import again',
          onPress: async () => {
            try {
              // Get the location from the recipe's cost data or default to Guam
              const location = recipe.extracted?.costLocation || 'Guam';
              await extraction.startReExtraction(id, location);
              // Navigate to home tab where the progress UI will show
              router.replace('/(tabs)/recipes');
            } catch (error: any) {
              const message = error?.message || 'Please try again in a moment.';
              Alert.alert('Couldn’t start the import', message);
            }
          },
        },
      ]
    );
  };
  
  // Get all ingredients from all components
  const allIngredients = recipe?.extracted.components.flatMap(
    (component) => component.ingredients
  ) || [];

  const costStatus = recipe?.extracted.derivedData?.cost?.status;

  const handleAddToGrocery = () => {
    if (!recipe) return;
    
    if (allIngredients.length === 0) {
      Alert.alert('No Ingredients', 'This recipe has no ingredients to add.');
      return;
    }

    // Open the ingredient picker modal
    setShowIngredientPicker(true);
  };

  const handleConfirmAddToGrocery = (selectedIngredients: Ingredient[]) => {
    if (!recipe || selectedIngredients.length === 0) {
      setShowIngredientPicker(false);
      return;
    }

    // A second tap can land before the first has disabled the button.
    if (addingToGrocery.current) return;
    addingToGrocery.current = true;
    addToGroceryMutation.mutate(
      {
        recipeId: recipe.id,
        recipeTitle: recipe.extracted.title,
        ingredients: selectedIngredients,
      },
      {
        onSettled: () => { addingToGrocery.current = false; },
        onSuccess: () => {
          setShowIngredientPicker(false);
          haptics.success();
          showToast({
            message: `${selectedIngredients.length} ingredient${selectedIngredients.length === 1 ? '' : 's'} added to your grocery list`,
            tone: 'success',
            actionLabel: 'View list',
            onAction: () => router.push('/(tabs)/grocery'),
          });
        },
        onError: () => {
          Alert.alert('Couldn’t add to grocery list', 'Your grocery list wasn’t changed. Please try again.');
        },
      }
    );
  };

  const requireRecipeAccount = (action: GuestRecipeAction, proceed: () => void) => {
    if (userId) { proceed(); return; }
    guestRecipeIntent.start(id, action, action === 'plan' && hasKnownServings ? currentServings : undefined);
    router.push('/(auth)/sign-in');
  };

  useEffect(() => {
    if (!recipe || !userId || !sessionId) return;
    const intent = guestRecipeIntent.take(id, sessionId);
    if (!intent) return;
    const action = intent.action;
    if (action === 'save') saveMutation.mutate(id, { onSuccess: (result) => {
      if (activeSession.current === sessionId && result.saved) showToast({ message: 'Saved to your library', tone: 'success' });
    } }, intent.guard);
    if (action === 'collection') setShowCollectionModal(true);
    if (action === 'plan') router.push(appRoutes.plannerRecipe(id, intent.servings));
    if (action === 'chat') setShowChatModal(true);
  }, [id, recipe, userId, sessionId]);

  const handleSaveToggle = () => {
    if (isSavePending) return;
    if (!userId) { requireRecipeAccount('save', () => undefined); return; }
    if (isSaved) {
      unsaveMutation.mutate(id);
    } else {
      saveMutation.mutate(id);
    }
  };

  const requireSafetySignIn = (onSignedIn: () => void) => {
    if (userId) {
      onSignedIn();
      return;
    }
    Alert.alert(
      'Sign in required',
      'Sign in to report content or manage blocked contributors.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign In', onPress: () => router.push('/(auth)/sign-in') },
      ],
    );
  };

  const handleBlockContributor = () => {
    if (!contributorId) return;
    requireSafetySignIn(() => {
      Alert.alert(
        `Block ${contributorName}?`,
        'Their public recipes will disappear from Discover, search, saved lists, and recommendations. You can unblock them in Settings.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Block',
            style: 'destructive',
            onPress: async () => {
              try {
                await blockMutation.mutateAsync(contributorId);
                router.back();
                showToast({ message: 'Contributor blocked. You won’t see their public recipes.', tone: 'success' });
              } catch (error) {
                Alert.alert('Couldn’t block contributor', getSafetyErrorMessage(error));
              }
            },
          },
        ],
      );
    });
  };

  const handleMoreOptions = () => {
    if (!recipe) return;
    const canShowReExtract = canReExtract && (isOwner || isAdmin);
    const actions: RecipeMenuAction[] = isOwner
      ? [
          { label: 'Add to Collection', onPress: () => requireRecipeAccount('collection', () => setShowCollectionModal(true)) },
          { label: 'Edit Recipe', onPress: () => router.push(`/edit-recipe/${id}`) },
          { label: 'Version History', onPress: () => setShowVersionHistory(true) },
          ...(canReExtract ? [{ label: 'Import again with AI', onPress: handleReExtract }] : []),
          ...(recipe.moderation_status === 'hidden'
            ? [{ label: 'Appeal Moderation Hold', onPress: () => setShowRecipeAppeal(true) }]
            : []),
          { label: 'Delete Recipe', onPress: handleDelete, destructive: true },
        ]
      : [
          { label: isSaved ? 'Remove from Library' : 'Save to Library', onPress: handleSaveToggle },
          { label: 'Add to Collection', onPress: () => requireRecipeAccount('collection', () => setShowCollectionModal(true)) },
          ...(canShowReExtract ? [{ label: 'Import again with AI', onPress: handleReExtract }] : []),
          ...(recipe.is_public
            ? [{
                label: 'Report Recipe',
                onPress: () => requireSafetySignIn(() => setReportTarget('recipe')),
              }]
            : []),
          ...(recipe.is_public && contributorId
            ? [
                {
                  label: 'Report Contributor',
                  onPress: () => requireSafetySignIn(() => setReportTarget('contributor')),
                },
                { label: `Block ${contributorName}`, onPress: handleBlockContributor, destructive: true },
              ]
            : []),
        ];

    if (Platform.OS === 'ios') {
      const destructiveIndex = actions.findIndex((action) => action.destructive);
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', ...actions.map((action) => action.label)],
          cancelButtonIndex: 0,
          destructiveButtonIndex: destructiveIndex >= 0 ? destructiveIndex + 1 : undefined,
        },
        (buttonIndex) => {
          if (buttonIndex > 0) actions[buttonIndex - 1]?.onPress();
        },
      );
      return;
    }

    setAndroidMenuActions(actions);
  };

  const handleOpenSource = async () => {
    if (recipe?.source_url) {
      await openRecipeSource(recipe.source_url);
    }
  };

  const handleToggleSharing = async () => {
    if (!recipe) return;
    const updateSharing = async () => {
      try {
        const result = await toggleSharingMutation.mutateAsync({ id, isPublic: !recipe.is_public });
        const presentation = getRecipeVisibilityPresentation(
          result.is_public,
          recipe.moderation_status,
        );
        Alert.alert(presentation.alertTitle, presentation.alertMessage);
      } catch (error: any) {
        const detail = error?.response?.data?.detail;
        if (error?.response?.status === 409 && detail?.code === 'SHARED_COPY_NOT_PUBLISHABLE') {
          Alert.alert('Can’t publish this recipe', detail.message || SHARED_COPY_PUBLISH_NOTE);
          return;
        }
        if (error?.response?.status === 409 && detail?.code === 'RECIPE_REVIEW_REQUIRED') {
          Alert.alert(
            'Review before publishing',
            detail.message || 'Complete and review this recipe before publishing it to Discover.',
            [
              { text: 'Not now', style: 'cancel' },
              { text: 'Edit Recipe', onPress: () => router.push(`/edit-recipe/${id}`) },
            ],
          );
          return;
        }
        Alert.alert('Couldn’t change visibility', 'Your recipe’s visibility didn’t change. Please try again.');
      }
    };

    if (recipe.is_public) {
      Alert.alert(
        'Review public recipe',
        `${formatPublishDisclosure(getPublishDisclosure(recipe))}\n\nMaking it private means people who saved it will no longer be able to open it. Public links you’ve sent will stop opening. Previews already in chats may still show the title and photo.`,
        [
          { text: 'Keep public', style: 'cancel' },
          { text: 'Make private', style: 'destructive', onPress: updateSharing },
        ],
      );
      return;
    }

    if (await requestPublishing(formatPublishDisclosure(getPublishDisclosure(recipe)))) {
      await updateSharing();
    }
  };

  const visibilityPresentation = recipe
    ? getRecipeVisibilityPresentation(recipe.is_public, recipe.moderation_status)
    : null;

  const view = recipeDetailView({ isLoading, isOffline, hasPreview: !!preview, hasRecipe: !!recipe, error });
  if (view === 'preview' && preview) {
    return <RecipeDetailPreview preview={preview} />;
  }

  if (view === 'loading') {
    return (
      <RecipeDetailFrame><View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.actionText} />
        <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
          Loading recipe...
        </Text>
      </View></RecipeDetailFrame>
    );
  }

  if (view === 'unavailable' || !recipe) {
    const loadError = view === 'offline'
      ? { title: 'You’re offline', message: 'Reconnect to load this recipe. Saved offline recipes are still available in your library.', canRetry: true }
      : recipeLoadError(error);
    return (
      <RecipeDetailFrame><View style={styles.centerContainer}>
        <Ionicons
          name="alert-circle-outline"
          size={52}
          color={colors.textMuted}
          style={styles.errorIcon}
        />
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          {loadError.title}
        </Text>
        <Text style={[styles.errorMessage, { color: colors.textSecondary }]}>{loadError.message}</Text>
        {loadError.canRetry && <TouchableOpacity style={styles.retryButton} onPress={() => { void refetch(); }}
          disabled={isFetching} accessibilityRole="button" accessibilityLabel="Retry loading recipe" accessibilityState={{ busy: isFetching, disabled: isFetching }}>
          <Text style={[styles.linkText, { color: colors.actionText }]}>{isFetching ? 'Retrying…' : 'Try again'}</Text>
        </TouchableOpacity>}
        <TouchableOpacity style={styles.retryButton} accessibilityRole="button" onPress={() => router.back()}>
          <Text style={[styles.linkText, { color: colors.actionText }]}>Go back</Text>
        </TouchableOpacity>
      </View></RecipeDetailFrame>
    );
  }

  const { extracted } = recipe;
  const cookingNotes = getCookingNotes(extracted.notes);
  const equipment = usableEquipment(extracted.equipment);
  const ingredientsCopyText = formatIngredientsCopyText(extracted.components, scaleFactor);
  const stepsCopyText = formatStepsCopyText(extracted.components);
  const estimateCount = extracted.components.flatMap(component => component.ingredients).filter(ing => getIngredientAmount(ing).isEstimate).length;
  const instructionCount = countUsableInstructions(extracted.components);
  const reviewLabel = getRecipeReviewLabel(recipe.review_state);
  const reviewDetails = isOwner
    ? getRecipeReviewDetails(
        recipe.review_state,
        recipe.uncertainty_count,
        recipe.extraction_evidence,
      )
    : null;
  const cookPresentation = getCookDraftPresentation(recipe.review_state, instructionCount);
  const facts = recipeFacts(hasKnownServings ? currentServings : null, extracted.times);
  const tagLabels = recipeTagLabels(extracted.tags);
  const openCookMode = () => {
    captureUsageAction('cook_mode_started');
    router.push({
      pathname: `/cook-mode/${id}` as any,
      params: isScaled ? { scaleFactor: scaleFactor.toString(), servings: currentServings.toString() } : {},
    });
  };
  /** Gate cook mode while keeping incomplete drafts usable. */
  const handleCook = () => {
    if (!cookPresentation.canCook) {
      Alert.alert(
        cookPresentation.alertTitle || 'Recipe needs details',
        cookPresentation.alertMessage || 'Add the missing recipe details before cooking.',
        isOwner
          ? [
              { text: 'Not now', style: 'cancel' },
              { text: 'Add Instructions', onPress: () => router.push(`/edit-recipe/${id}`) },
            ]
          : [{ text: 'OK' }],
      );
      return;
    }
    if (cookPresentation.alertTitle && cookPresentation.alertMessage) {
      Alert.alert(cookPresentation.alertTitle, cookPresentation.alertMessage, [
        { text: 'Cancel', style: 'cancel' },
        ...(hasExternalSource
          ? [{ text: 'Open Original', onPress: handleOpenSource }]
          : []),
        { text: 'Cook with Draft', onPress: openCookMode },
      ]);
      return;
    }
    openCookMode();
  };
  
  const { icon: sourceIcon, label: sourceLabel } = getRecipeSourcePresentation(recipe.source_type);
  const sourcePlayback = getSourcePlayback(recipe.source_url);

  const tabs: { key: TabType; label: string }[] = [
    { key: 'ingredients', label: 'Ingredients' },
    { key: 'steps', label: 'Steps' },
    { key: 'nutrition', label: 'Nutrition' },
    ...(costSummary ? [{ key: 'cost' as TabType, label: 'Cost' }] : []),
  ];

  // Recipe scaling logic - now using the shared scaleQuantity utility from useScaledServings
  // scaleFactor, currentServings, isScaled are provided by useScaledServings hook above

  return (
    <>
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <RecipeDetailScroll
          title={extracted.title}
          expectHero={Boolean(recipe.thumbnail_url?.trim()) || thumbnailPending}
          actions={[
            { icon: 'share-outline', accessibilityLabel: 'Share recipe', onPress: () => setShowShareSheet(true) },
            { icon: 'ellipsis-horizontal', accessibilityLabel: 'More recipe options', onPress: handleMoreOptions },
          ]}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: spacing.lg }]}
          dock={<RecipeCookBar
            onAsk={() => requireRecipeAccount('chat', () => setShowChatModal(true))}
            primary={canShowRecipePrimaryAction(isOwner, cookPresentation.canCook)
              ? { title: cookPresentation.canCook ? 'Start cooking' : 'Add instructions', onPress: handleCook } : undefined}
            save={isOwner ? undefined : { saved: isSaved, busy: isSavePending || isSavedStatusLoading, onPress: handleSaveToggle }} />}
          hero={<RecipeHero
            key={recipe.id}
            photoOnly
            recipeTitle={extracted.title}
            sourceUrl={recipe.source_url}
            thumbnailUrl={recipe.thumbnail_url}
            thumbnailPending={thumbnailPending}
            onOpenSource={handleOpenSource}
          />}
        >
          {/* Content */}
          <RNView style={styles.content}>
            {error && <RNView style={[styles.refreshNotice, { borderColor: colors.border }]}>
              <Text style={{ flex: 1, color: colors.textSecondary }}>Couldn’t refresh. Showing the saved recipe.</Text>
              <TouchableOpacity style={styles.retryButton} disabled={isFetching} accessibilityRole="button"
                accessibilityLabel="Retry refreshing recipe" accessibilityState={{ busy: isFetching }} onPress={() => { void refetch(); }}>
                <Text style={{ color: colors.actionText }}>{isFetching ? 'Retrying…' : 'Retry'}</Text>
              </TouchableOpacity>
            </RNView>}
            {/* Title */}
            <Text selectable accessibilityRole="header" fitWidth={titleWidth} style={[styles.title, { color: colors.text, fontSize: scaleFontSize(28), lineHeight: scaleFontSize(34) }]}>
              {extracted.title}
            </Text>

            {isOwner && recipe.moderation_status === 'hidden' && (
              <RNView style={[styles.moderationNotice, { backgroundColor: `${colors.warning}20`, borderColor: colors.warning }]}>
                <Ionicons name="alert-circle-outline" size={22} color={colors.warning} />
                <RNView style={styles.moderationNoticeCopy}>
                  <Text style={[styles.moderationNoticeTitle, { color: colors.text }]}>Hidden from public view</Text>
                  <Text style={[styles.moderationNoticeText, { color: colors.textSecondary }]}>
                    You can still use this recipe while the moderation hold is active.
                  </Text>
                </RNView>
                <TouchableOpacity onPress={() => setShowRecipeAppeal(true)} accessibilityRole="button" style={styles.moderationAppeal}>
                  <Text style={[styles.moderationAppealText, { color: colors.actionText }]}>Appeal</Text>
                </TouchableOpacity>
              </RNView>
            )}

            <Text style={[styles.source, { color: colors.textSecondary }]}>
              {recipeCreditLine(recipe, sourceLabel) || (isSharedCopy(recipe) ? 'Shared recipe' : isOwner ? 'Your recipe' : 'Community recipe')}
            </Text>
            {facts.length > 0 && <RNView style={styles.facts}>
              {facts.map((fact) => (
                <RNView
                  key={fact.label}
                  style={[styles.fact, { backgroundColor: colors.chipBackground, borderColor: colors.chipBorder }]}
                  accessible
                  accessibilityLabel={`${fact.value} ${fact.label}`}
                >
                  <Ionicons name={fact.icon} size={16} color={colors.chipForeground} />
                  <Text style={[styles.factText, { color: colors.chipForeground }]}>
                    <Text style={[styles.factValue, { color: colors.chipForeground }]}>{fact.value}</Text>{` ${fact.label}`}
                  </Text>
                </RNView>
              ))}
            </RNView>}
            <RecipeMacros macros={macrosAtAGlance(extracted.nutrition, extracted.derivedData?.nutrition, scaleFactor, nutritionBasis, extracted.servings ?? null)}
              expanded={activeTab === 'nutrition'} onToggle={() => selectTab(activeTab === 'nutrition' ? 'ingredients' : 'nutrition')}
              onEstimate={isOwner && allIngredients.length > 0 ? refreshNutrition : undefined} busy={isRefreshingNutrition} error={nutritionError}>
              {/* Mount only while open: updating a display:none Fabric subtree crashes native layout. Basis selection stays above the disclosure. */}
              {activeTab === 'nutrition' && <NutritionPanel macrosAbove key={`nutrition-${id}`} nutrition={extracted.nutrition} metadata={extracted.derivedData?.nutrition}
                recipeServings={extracted.servings ?? null}
                scaleFactor={scaleFactor}
                selectedBasisId={nutritionBasis} onBasisChange={setNutritionBasis}
                isLoading={isRefreshingNutrition} error={nutritionError} onRefresh={isOwner ? refreshNutrition : undefined} />}
            </RecipeMacros>
            <RNView style={styles.recipeActions}>
              <RecipeDetailAction icon="calendar-outline" title="Plan" onPress={() => requireRecipeAccount('plan', () => router.push(appRoutes.plannerRecipe(id, hasKnownServings ? currentServings : undefined)))} />
              <RecipeDetailAction icon="cart-outline" title="Groceries" onPress={handleAddToGrocery} />
              {hasKnownServings && <RecipeDetailAction icon="people-outline" title="Scale" selected={showScale} onPress={() => setShowScale(value => !value)} />}
            </RNView>
            {/* Picked servings are kept for next time, so a closed stepper still says so, in the same spot and height. */}
            {!showScale && isScaled && <RNView style={[styles.servingsStepper, styles.servingsKept, { backgroundColor: colors.backgroundSecondary }]}>
              <Text style={[styles.servingsKeptText, { color: colors.text }]}>{servingsLabel(currentServings, originalServings)}</Text>
              <TouchableOpacity style={styles.servingsBack} onPress={() => { setShowScale(true); void resetServings(); }} accessibilityRole="button" accessibilityLabel={`Go back to ${originalServings} servings`}>
                <Text style={{ color: colors.actionText, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{`Back to ${originalServings}`}</Text>
              </TouchableOpacity>
            </RNView>}
            {showScale && hasKnownServings && <RNView style={[styles.servingsStepper, { backgroundColor: colors.backgroundSecondary }]}>
              <TouchableOpacity style={styles.scaleButton} onPress={() => setScaledServings(Math.max(1, currentServings - 1))}
                disabled={currentServings <= 1} accessibilityRole="button" accessibilityLabel="Decrease servings" accessibilityState={{ disabled: currentServings <= 1 }}>
                <Ionicons name="remove" size={22} color={currentServings <= 1 ? colors.textMuted : colors.actionText} />
              </TouchableOpacity>
              <Text style={styles.servingsLabel}>{servingsLabel(currentServings, isScaled ? originalServings : null)}</Text>
              <TouchableOpacity style={styles.scaleButton} onPress={() => setScaledServings(currentServings + 1)} accessibilityRole="button" accessibilityLabel="Increase servings">
                <Ionicons name="add" size={22} color={colors.actionText} />
              </TouchableOpacity>
              {/* Reset keeps its slot before the first change, so + doesn't slide under a second tap (UI-07). */}
              <TouchableOpacity style={styles.scaleButton} onPress={resetServings} disabled={!isScaled} accessibilityRole="button" accessibilityLabel="Reset to original servings"
                accessibilityState={{ disabled: !isScaled }}><Ionicons name="refresh" size={20} color={isScaled ? colors.actionText : colors.textMuted} /></TouchableOpacity>
            </RNView>}

            {(reviewDetails || reviewLabel || extracted.lowConfidence) && (
              <TouchableOpacity style={[styles.reviewBanner, { backgroundColor: `${colors.warning}1F` }]} accessibilityRole="button"
                accessibilityLabel={reviewDetails?.actionLabel || 'Check recipe details'} activeOpacity={0.75}
                onPress={() => recipe.review_state === 'source_incomplete'
                  ? (isOwner ? router.push(`/edit-recipe/${id}`) : Alert.alert('Needs a check', reviewDetails?.message)) : (isOwner ? setShowDetailsReview(true) : Alert.alert('Needs a check', reviewDetails?.message || reviewLabel || 'Some details may be uncertain.'))}>
                <Ionicons name="alert-circle-outline" size={20} color={colors.warning} />
                <RNView style={styles.reviewBannerCopy}>
                  <Text style={[styles.reviewBannerTitle, { color: colors.text }]}>Needs a check</Text>
                  <Text style={[styles.reviewBannerText, { color: colors.textSecondary }]}>
                    {(recipe.review_state === 'source_incomplete' && reviewDetails?.message) || reviewLabel || 'Some details may be uncertain.'}
                  </Text>
                </RNView>
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              </TouchableOpacity>
            )}

          </RNView>
            <RNView style={styles.body}>
            <RNView>
              {(

                <>
                  <RNView style={styles.sectionHeaderRow}>
                    <Text accessibilityRole="header" style={[styles.sectionTitle, styles.sectionHeaderTitle]}>Ingredients</Text>
                    <RecipeCopyAction
                      label="Copy ingredients"
                      text={ingredientsCopyText}
                      copiedMessage="Ingredients copied"
                    />
                  </RNView>
                  {extracted.components.map((component, compIndex) => (
                    <RecipeIngredientGroup key={compIndex}
                      title={extracted.components.length > 1 ? component.name : undefined}
                      ingredients={component.ingredients} scaleFactor={scaleFactor} isScaled={isScaled}
                      scaleFontSize={scaleFontSize} showCosts selectable
                      checked={index => checkedIngredients.has(`${compIndex}:${index}`)}
                      onToggle={index => {
                        setCheckedIngredients(previous => {
                          const next = new Set(previous); const key = `${compIndex}:${index}`;
                          next.has(key) ? next.delete(key) : next.add(key); return next;
                        });
                        haptics.selection();
                      }} />
                  ))}
                  <AllTickedNote total={allIngredients.length} ticked={checkedIngredients.size} />
                  {equipment.length > 0 && <>
                    <Text accessibilityRole="header" style={styles.sectionTitle}>Equipment</Text>
                    <RecipeEquipmentList equipment={equipment} selectable />
                  </>}
                  {equipment.length === 0 && isOwner && allIngredients.length > 0 && <TouchableOpacity onPress={() => router.push(`/edit-recipe/${id}?focus=equipment`)}
                    style={styles.addEquipment} accessibilityRole="button" accessibilityHint="Opens this recipe to list what to get out">
                    <Ionicons name="add" size={20} color={colors.actionText} />
                    <Text style={{ color: colors.actionText, fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1 }}>Add equipment</Text>
                  </TouchableOpacity>}
                </>
              )}

              {(

                <>
                  <RNView style={styles.sectionHeaderRow}>
                    <Text accessibilityRole="header" style={[styles.sectionTitle, styles.sectionHeaderTitle]}>Steps</Text>
                    <RecipeCopyAction
                      label="Copy steps"
                      text={stepsCopyText}
                      copiedMessage="Steps copied"
                    />
                  </RNView>
                  {isScaled && instructionCount > 0 && <Text style={[styles.stepServings, { color: colors.textSecondary }]}>{unscaledSteps(originalServings, 'the steps', currentServings)}</Text>}
                  {/* Steps */}
                  {extracted.components.map((component, compIndex) => component.steps.length > 0 && (
                    <RNView key={compIndex} style={styles.componentSection}>
                      {extracted.components.length > 1 && component.name && (
                        <Text selectable accessibilityRole="header" style={[styles.componentTitle, { color: colors.textSecondary }]}>
                          {component.name}
                        </Text>
                      )}
                      <Card noPadding style={{ overflow: 'hidden' }}>
                      {component.steps.map((step, stepIndex) => (
                        <RNView key={stepIndex} style={styles.stepRow}>
                          <RNView style={styles.stepNumber}>
                            <Text style={[styles.stepNumberText, { color: colors.textSecondary }]}>{extracted.components.slice(0, compIndex).reduce((sum, part) => sum + part.steps.length, 0) + stepIndex + 1}</Text>
                          </RNView>
                          <Text selectable style={[styles.stepText, { color: colors.text, fontSize: scaleFontSize(17), lineHeight: scaleFontSize(24) }]}>
                            {step}
                          </Text>
                          {stepIndex < component.steps.length - 1 && <RNView style={[styles.stepSeparator, { backgroundColor: colors.hairline }]} />}
                        </RNView>
                      ))}
                      </Card>
                      {getCookingNotes(component.notes) && <Text selectable style={[styles.notesText, { color: colors.textSecondary, paddingHorizontal: 16, paddingTop: 8 }]}>{getCookingNotes(component.notes)}</Text>}
                    </RNView>
                  ))}
                </>
              )}

              <Text accessibilityRole="header" style={styles.sectionTitle}>More</Text>
              <RNView style={{ backgroundColor: colors.backgroundSecondary, borderRadius: 12, overflow: 'hidden' }}>
              {cookingNotes && !userId && <>
                <RecipeDetailRow icon="document-text-outline" title="Recipe notes" onPress={() => setShowRecipeNotes(!showRecipeNotes)} accessibilityState={{ expanded: showRecipeNotes }}
                  accessory={<Ionicons name={showRecipeNotes ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />} />
                {showRecipeNotes && <Text selectable style={{ padding: 16, color: colors.textSecondary, fontSize: 17, lineHeight: 24 }}>{cookingNotes}</Text>}
              </>}
            {userId && (
              <RecipeOrganizer
                compact panels={['notes']} recipeNotes={cookingNotes}
                startNote={openNote === 'add'} onNoteStarted={() => router.setParams({ note: undefined })}
                recipeTitle={extracted.title}
                collections={recipeCollections}
                areCollectionsLoading={isCollectionsLoading || isRecipeCollectionsLoading}
                onOpenCollection={(collectionId) => router.push(appRoutes.collection(collectionId))}
                onManageCollections={() => setShowCollectionModal(true)}
                planEntries={recipePlanEntries}
                isPlanLoading={isRecipePlanLoading}
                hasPlanError={isRecipePlanError}
                isPlanRetrying={isRecipePlanRetrying}
                onOpenPlanDate={(date) => router.push(appRoutes.plannerDate(date))}
                onPlanRecipe={() => router.push(appRoutes.plannerRecipe(id, hasKnownServings ? currentServings : undefined))}
                onRetryPlan={() => { void refetchRecipePlan(); }}
                savedNote={personalNote?.note_text}
                isNoteLoading={isNoteLoading}
                isNoteSaving={updateNoteMutation.isPending || deleteNoteMutation.isPending}
                onSaveNote={handleSaveNote} onDeleteNote={handleDeleteNote}
              />
            )}

              {costSummary && <RecipeDetailRow icon="pricetag-outline" title="Estimated cost"
                value={`$${costSummary.total.toFixed(2)}`}
                accessibilityValue={{ text: `$${costSummary.total.toFixed(2)}` }}
                accessibilityState={{ expanded: activeTab === 'cost' }}
                onPress={() => selectTab(activeTab === 'cost' ? 'ingredients' : 'cost')}
                accessory={<Ionicons name={activeTab === 'cost' ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />} />}
              {activeTab === 'cost' && costSummary && (
                <RNView style={styles.costPanel}>
                  {costStatus && costStatus !== 'current' && (
                    <RNView style={[
                      styles.estimateNotice,
                      {
                        backgroundColor: costStatus === 'stale' ? colors.warning + '14' : colors.backgroundElevated,
                        borderColor: costStatus === 'stale' ? colors.warning : colors.border,
                      },
                    ]}>
                      <Ionicons name="pricetag-outline" size={20} color={costStatus === 'stale' ? colors.warning : colors.textMuted} />
                      <RNView style={styles.estimateNoticeCopy}>
                        <Text style={[styles.estimateNoticeTitle, { color: colors.text }]}>Estimated cost</Text>
                        <Text style={[styles.estimateNoticeText, { color: colors.textSecondary }]}>
                          {costStatus === 'stale'
                            ? 'Ingredients or servings changed, so this earlier cost estimate may no longer match.'
                            : 'Prices vary by store and this older estimate has not been freshness-verified.'}
                        </Text>
                      </RNView>
                    </RNView>
                  )}
                  {/* Cost Summary */}
                  <RNView style={styles.costSummaryCard}>
                    <RNView style={[styles.costTotalBox, { backgroundColor: colors.tint }]}>
                      <Text style={[styles.costTotalLabel, { color: colors.onTint }]}>Estimated Total Cost</Text>
                      <Text style={[styles.costTotalValue, { color: colors.onTint }]}>
                        ${costSummary.total.toFixed(2)}
                      </Text>
                      {isScaled && (
                        <Text style={[styles.costScaledNote, { color: colors.onTint }]}>
                          for {servingsLabel(currentServings, originalServings)}
                        </Text>
                      )}
                    </RNView>
                    
                    {!hasKnownServings && <Text style={[styles.notesText, { color: colors.textSecondary }]}>For the whole recipe. A serving count was not provided.</Text>}
                    <RNView style={styles.costMetaRow}>
                      {costSummary.perServing !== null && <RNView style={[styles.costMetaItem, { backgroundColor: colors.backgroundElevated }]}>
                        <Text style={[styles.costMetaValue, { color: colors.text }]}>
                          ${costSummary.perServing!.toFixed(2)}
                        </Text>
                        <Text style={[styles.costMetaLabel, { color: colors.textMuted }]}>
                          per serving
                        </Text>
                      </RNView>}
                      <RNView style={[styles.costMetaItem, { backgroundColor: colors.backgroundElevated }]}>
                        <RNView style={styles.costMetaValueRow}>
                          <Ionicons name="location-outline" size={16} color={colors.text} />
                          <Text style={[styles.costMetaValue, { color: colors.text, marginBottom: 0 }]}>
                            {extracted.costLocation}
                          </Text>
                        </RNView>
                        <Text style={[styles.costMetaLabel, { color: colors.textMuted }]}>
                          pricing region
                        </Text>
                      </RNView>
                    </RNView>
                  </RNView>

                  {/* Cost Breakdown */}
                  <RNView style={styles.costBreakdownSection}>
                    <Text style={[styles.costBreakdownTitle, { color: colors.text }]}>
                      Ingredient Costs
                    </Text>
                    {extracted.components.map((component, compIndex) => (
                      <RNView key={compIndex}>
                        {extracted.components.length > 1 && (
                          <Text style={[styles.componentTitle, { color: colors.textSecondary }]}>
                            {component.name}
                          </Text>
                        )}
                        {component.ingredients
                          .filter(ing => typeof ing.estimatedCost === 'number')
                          .map((ing, ingIndex) => {
                            const scaledCost = (ing.estimatedCost || 0) * scaleFactor;
                            const amount = getIngredientAmount(ing);
                            const { quantity: scaledQty, unit } = cookAmount(amount.quantity, amount.unit, scaleFactor);
                            
                            return (
                              <RNView 
                                key={ingIndex} 
                                style={[styles.costItem, { borderBottomColor: colors.hairline }]}
                              >
                                <RNView style={styles.costItemLeft}>
                                  <Text style={[styles.costItemName, { color: colors.text }]}>
                                    {countedName(ing.name, scaledQty, unit)}
                                  </Text>
                                  {scaledQty && (
                                    <Text accessibilityLabel={spokenQuantity(`${scaledQty}${unit ? ` ${unit}` : ''}${amount.isEstimate ? ' · AI estimate' : ''}`)} style={[styles.costItemQty, { color: colors.textMuted }]}>
                                      {scaledQty}{unit ? ` ${unit}` : ''}{amount.isEstimate ? ' · AI estimate' : ''}
                                    </Text>
                                  )}
                                </RNView>
                                <Text style={[styles.costItemPrice, { color: colors.actionText }]}>
                                  ${scaledCost.toFixed(2)}
                                </Text>
                              </RNView>
                            );
                          })}
                      </RNView>
                    ))}
                  </RNView>
                </RNView>
              )}
            {userId && (
              <RecipeOrganizer
                compact panels={['collections', 'plan']}
                recipeTitle={extracted.title}
                collections={recipeCollections}
                areCollectionsLoading={isCollectionsLoading || isRecipeCollectionsLoading}
                onOpenCollection={(collectionId) => router.push(appRoutes.collection(collectionId))}
                onManageCollections={() => setShowCollectionModal(true)}
                planEntries={recipePlanEntries}
                isPlanLoading={isRecipePlanLoading}
                hasPlanError={isRecipePlanError}
                isPlanRetrying={isRecipePlanRetrying}
                onOpenPlanDate={(date) => router.push(appRoutes.plannerDate(date))}
                onPlanRecipe={() => router.push(appRoutes.plannerRecipe(id, hasKnownServings ? currentServings : undefined))}
                onRetryPlan={() => { void refetchRecipePlan(); }}
                savedNote={personalNote?.note_text}
                isNoteLoading={isNoteLoading}
                isNoteSaving={updateNoteMutation.isPending}
                onSaveNote={handleSaveNote}
              />
            )}

            <OfflineRecipeControl recipeId={id} eligible={Boolean(recipe.is_owner || savedStatus?.is_saved)} />
            
            {/* A copy saved from someone's link stays private; only its cook can publish it. */}
            {isOwner && isSharedCopy(recipe) && (
              <RecipeDetailRow icon="lock-closed-outline" title="Private recipe" value={SHARED_COPY_PUBLISH_NOTE} stacked accessory={<></>} />
            )}

            {/* Share to Library Toggle - only show for owner */}
            {isOwner && !isSharedCopy(recipe) && (
              <RecipeDetailRow icon={recipe.is_public ? 'globe' : 'globe-outline'}
                title={toggleSharingMutation.isPending ? 'Updating visibility...' : 'Public in Discover'}
                onPress={handleToggleSharing} disabled={toggleSharingMutation.isPending}
                accessibilityLabel={`${visibilityPresentation?.label}. ${visibilityPresentation?.subtitle}`}
                accessibilityHint={visibilityPresentation?.accessibilityHint}
                accessibilityState={{ busy: toggleSharingMutation.isPending }}
                value={visibilityPresentation?.value} />
            )}

            {hasExternalSource && !sourcePlayback && (
              <RecipeDetailRow icon={sourceIcon as keyof typeof Ionicons.glyphMap} title={`View on ${sourceLabel}`} onPress={handleOpenSource}
                accessibilityRole="link" accessibilityLabel={`View recipe on ${sourceLabel}`}
                accessory={<Ionicons name="open-outline" size={18} color={colors.textMuted} />} />
            )}

            {!userId && <>
              <RecipeDetailRow icon="calendar-outline" title="Plan" accessibilityLabel="Plan recipe"
                onPress={() => requireRecipeAccount('plan', () => router.push(appRoutes.plannerRecipe(id, hasKnownServings ? currentServings : undefined)))} />
              <RecipeDetailRow icon="folder-outline" title="Collect" accessibilityLabel="Add recipe to collection"
                onPress={() => requireRecipeAccount('collection', () => setShowCollectionModal(true))} />
            </>}

            {sourcePlayback && <>
              <RecipeDetailRow icon="play-circle-outline" title="Source video" accessibilityLabel="Source video" accessibilityState={{ expanded: showSourceTools }} onPress={() => setShowSourceTools(!showSourceTools)}
                accessory={<Ionicons name={showSourceTools ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />} />
              {showSourceTools && <RecipeHero recipeTitle={extracted.title} sourceUrl={recipe.source_url} onOpenSource={handleOpenSource} />}
            </>}


            {isOwner && recipe.source_type === 'photo' && <RecipeDetailRow icon="images-outline" title="Original pages"
              onPress={() => router.push({ pathname: '/recipe-source-pages', params: { id } })} />}
            </RNView>
            </RNView>
            {tagLabels.length > 0 && <RNView style={styles.tags} accessibilityLabel={`Tags: ${tagLabels.join(', ')}`} accessible>
              {tagLabels.map((tag) => <Text key={tag} style={[styles.tag, { color: colors.tagForeground, backgroundColor: colors.tagBackground }]}>{tag}</Text>)}
            </RNView>}


          </RNView>
          {/* Similar Recipes Section */}
          {(isSimilarLoading || (similarRecipes && similarRecipes.length > 0)) && (
            <RNView style={styles.similarSection}>
              <TouchableOpacity style={styles.relatedDisclosure} onPress={() => setShowRelated(!showRelated)}
                accessibilityRole="button" accessibilityLabel="More recipes like this" accessibilityState={{ expanded: showRelated }}>
                <Text style={[styles.sectionTitle, styles.similarTitle, { color: colors.text }]}>More recipes like this</Text>
                <Ionicons name={showRelated ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
              </TouchableOpacity>
              {showRelated && (isSimilarLoading ? (
                <SkeletonSimilarRecipes count={3} />
              ) : (
              <ScrollView 
                horizontal 
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.similarScroll}
              >
                {similarRecipes?.map((item: RecipeListItem) => (
                  <SimilarRecipeCard
                    key={item.id}
                    item={item}
                    onPress={() => router.push(`/recipe/${item.id}`)}
                    colors={colors}
                  />
                ))}
        </ScrollView>
              ))}
            </RNView>
          )}
        </RecipeDetailScroll>
      </KeyboardAvoidingView>

      {showDetailsReview && isOwner && (
        <RecipeDetailsReview
          recipe={recipe}
          onClose={() => setShowDetailsReview(false)}
          onOpenSource={hasExternalSource ? handleOpenSource : undefined}
          onEdit={() => { setShowDetailsReview(false); router.push(`/edit-recipe/${id}`); }}
        />
      )}

      {/* Add Ingredients Modal */}
      {recipe && (
        <AddIngredientsModal
          visible={showIngredientPicker}
          onClose={() => setShowIngredientPicker(false)}
          onConfirm={handleConfirmAddToGrocery}
          ingredients={allIngredients}
          recipeTitle={recipe.extracted.title}
          isLoading={addToGroceryMutation.isPending}
          scaleFactor={scaleFactor}
          currentServings={currentServings}
          originalServings={originalServings}
        />
      )}

      <ShareRecipeSheet recipe={recipe} isOwner={isOwner} visible={showShareSheet} onClose={() => setShowShareSheet(false)}
        scaledServings={isScaled ? currentServings : null} />

      {/* AI Chat Modal */}
      {recipe && (
        <RecipeChatModal
          isVisible={showChatModal}
          onClose={() => setShowChatModal(false)}
          recipe={recipe}
          servings={isScaled ? { making: currentServings, written: originalServings } : undefined}
        />
      )}
      
      {/* Add to Collection Modal */}
      {recipe && (
        <AddToCollectionModal
          visible={showCollectionModal}
          onClose={() => setShowCollectionModal(false)}
          recipeId={id}
          recipeTitle={extracted?.title || 'Recipe'}
        />
      )}

      {/* Version History Modal */}
      {recipe && (
        <VersionHistoryModal
          visible={showVersionHistory}
          onClose={() => setShowVersionHistory(false)}
          recipeId={id}
          currentTitle={extracted?.title}
        />
      )}

      {recipe && reportTarget && (
        <SafetyActionModal
          visible
          mode="report"
          targetType={reportTarget}
          targetLabel={reportTarget === 'recipe' ? recipe.extracted.title : contributorName}
          isSubmitting={reportMutation.isPending}
          onClose={() => setReportTarget(null)}
          onSubmit={async ({ category, details }) => {
            if (!category) return;
            try {
              await reportMutation.mutateAsync({
                target_type: reportTarget,
                category: category as ReportCategory,
                details: details || undefined,
                ...(reportTarget === 'recipe'
                  ? { recipe_id: recipe.id }
                  : { contributor_id: contributorId || undefined }),
              });
              setReportTarget(null);
              Alert.alert('Report submitted', 'Thank you. You can track its status in Settings → Safety Center.');
            } catch (error) {
              Alert.alert('Couldn’t submit report', getSafetyErrorMessage(error));
            }
          }}
        />
      )}

      {recipe && (
        <SafetyActionModal
          visible={showRecipeAppeal}
          mode="appeal"
          targetType="recipe"
          targetLabel={recipe.extracted.title}
          isSubmitting={appealMutation.isPending}
          onClose={() => setShowRecipeAppeal(false)}
          onSubmit={async ({ details }) => {
            try {
              await appealMutation.mutateAsync({
                target_type: 'recipe',
                recipe_id: recipe.id,
                details,
              });
              setShowRecipeAppeal(false);
              Alert.alert('Appeal submitted', 'You can track its status in Settings → Safety Center.');
            } catch (error) {
              Alert.alert('Couldn’t submit appeal', getSafetyErrorMessage(error));
            }
          }}
        />
      )}

      <Modal
        visible={androidMenuActions !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setAndroidMenuActions(null)}
      >
        <RNView style={styles.optionsBackdrop}>
          <TapOutside onPress={() => setAndroidMenuActions(null)} />
          <RNView
            style={[
              styles.optionsSheet,
              {
                backgroundColor: colors.background,
                paddingBottom: Math.max(insets.bottom, spacing.md),
              },
            ]}
          >
            <RNView style={styles.optionsHandle} />
            <Text style={[styles.optionsTitle, { color: colors.text }]}>Recipe options</Text>
            {androidMenuActions?.map((action) => (
              <TouchableOpacity
                key={action.label}
                style={[styles.optionsAction, { borderTopColor: colors.border }]}
                accessibilityRole="button"
                onPress={() => {
                  setAndroidMenuActions(null);
                  setTimeout(action.onPress, 150);
                }}
              >
                <Text
                  style={[
                    styles.optionsActionText,
                    { color: action.destructive ? colors.error : colors.text },
                  ]}
                >
                  {action.label}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[styles.optionsCancel, { backgroundColor: colors.backgroundSecondary }]}
              accessibilityRole="button"
              onPress={() => setAndroidMenuActions(null)}
            >
              <Text style={[styles.optionsCancelText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
          </RNView>
        </RNView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontFamily: fontFamily.display, fontSize: 22, lineHeight: 28, marginBottom: 12, marginTop: 24 },
  sectionHeaderRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4, marginTop: 24, marginBottom: 12 },
  sectionHeaderTitle: { marginTop: 0, marginBottom: 0, flexShrink: 1 },
  source: { fontSize: 15, lineHeight: 20, marginBottom: 16 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 8, marginBottom: 20 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, borderWidth: 1 },
  factText: { fontSize: 14, lineHeight: 19 },
  factValue: { fontWeight: '600' },
  recipeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepServings: { fontSize: 15, lineHeight: 20, marginTop: -4, marginBottom: 12 },
  servingsStepper: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 4, marginTop: 8 },
  addEquipment: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' },
  servingsKept: { flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, minHeight: 44, paddingHorizontal: 16 },
  servingsKeptText: { fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  servingsBack: { minHeight: 44, justifyContent: 'center' },
  servingsLabel: { flex: 1, textAlign: 'center', fontSize: 17, lineHeight: 22, fontWeight: '600' },
  reviewBanner: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, minHeight: 48, marginTop: 16 },
  reviewBannerCopy: { flex: 1, gap: 2 },
  reviewBannerTitle: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  reviewBannerText: { fontSize: 13, lineHeight: 18 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  tag: { fontSize: 13, lineHeight: 18, fontWeight: '600', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, overflow: 'hidden' },
  body: { paddingHorizontal: layout.margin },
  container: {
    flex: 1,
  },
  refreshNotice: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: spacing.md },
  supportingContent: { paddingHorizontal: layout.margin },
  errorMessage: { textAlign: 'center', marginBottom: spacing.md },
  retryButton: { minHeight: 44, minWidth: 88, alignItems: 'center', justifyContent: 'center' },
  preparation: { paddingTop: 4, paddingBottom: spacing.md, marginBottom: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, gap: spacing.xs },
  prepLink: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md },
  relatedDisclosure: { minHeight: 48, marginTop: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  scrollContent: {
    flexGrow: 1,
  },
  moderationNotice: {
    marginTop: spacing.md,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  moderationNoticeCopy: { flex: 1, gap: 2 },
  moderationNoticeTitle: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  moderationNoticeText: { fontSize: fontSize.xs, lineHeight: 17 },
  moderationAppeal: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  moderationAppealText: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  optionsBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  optionsSheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    ...shadows.strong,
  },
  optionsHandle: {
    alignSelf: 'center',
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(128, 128, 128, 0.4)',
    marginBottom: spacing.md,
  },
  optionsTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
    marginBottom: spacing.sm,
  },
  optionsAction: {
    minHeight: 52,
    justifyContent: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  optionsActionText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  optionsCancel: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    marginTop: spacing.sm,
  },
  optionsCancelText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  loadingText: {
    marginTop: spacing.md,
    fontSize: fontSize.md,
  },
  errorIcon: {
    marginBottom: spacing.md,
  },
  errorTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.md,
  },
  linkText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  content: {
    paddingHorizontal: layout.margin,
    paddingVertical: 16,
  },
  title: {
    fontSize: fontSize.xxl,
    // The one Fraunces moment on the screen.
    fontFamily: fontFamily.recipeTitle,
    lineHeight: 34,
    marginBottom: 6,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
  },
  metaIcon: {
    fontSize: 16,
  },
  metaValue: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  metaLabel: {
    fontSize: fontSize.sm,
  },
  // Scalable servings
  metaItemScalable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
  },
  scaleButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
  servingsDisplay: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  resetButton: {
    width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
    marginLeft: spacing.xs,
  },
  // Notes section
  notesSection: {
    padding: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.lg,
  },
  notesTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  notesTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  notesText: {
    fontSize: fontSize.md,
    lineHeight: 22,
  },
  qualityBadge: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    marginBottom: spacing.md,
  },
  qualityText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  reviewCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.lg,
    gap: spacing.md,
  },
  reviewCardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  reviewCardIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reviewCardCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  reviewCardTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  reviewCardMessage: {
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  reviewSourceRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  reviewSourceText: {
    flex: 1,
    fontSize: fontSize.sm,
    lineHeight: 19,
  },
  reviewSourceButton: {
    minHeight: 44,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderRadius: radius.md,
  },
  reviewSourceButtonText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  tagContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  // Floating button styles
  sourceButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 0,
    marginBottom: spacing.sm,
  },
  sourceButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    flex: 1,
  },
  shareButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 0,
    marginBottom: spacing.sm,
  },
  shareButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  shareButtonCopy: {
    flex: 1,
  },
  shareButtonSubtitle: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  publicBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radius.md,
    marginBottom: spacing.lg,
  },
  publicBadgeText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  tabContainer: {
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    borderBottomWidth: 1,
  },
  tabRow: { flexGrow: 1 },
  tab: {
    flex: 1,
    minHeight: 48, paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabText: {
    fontSize: fontSize.md,
  },
  tabTextActive: {
    fontWeight: fontWeight.semibold,
  },
  componentSection: {
    marginBottom: spacing.md,
  },
  componentTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  stepSeparator: { position: 'absolute', left: 60, right: 16, bottom: 0, height: StyleSheet.hairlineWidth },
  stepNumber: {
    minWidth: 32,
    minHeight: 24,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
  },
  stepNumberText: {
    fontSize: 17, lineHeight: 24,
    fontWeight: fontWeight.semibold,
  },
  stepText: {
    flex: 1,
    fontSize: fontSize.md,
    lineHeight: 24,
  },
  ingredientsRefHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.sm,
  },
  ingredientsRefTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
  },
  ingredientsRefTitle: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  scaledBadge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    marginLeft: spacing.sm,
  },
  scaledBadgeText: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  ingredientsRefContent: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.lg,
  },
  ingredientsRefCompTitle: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
    marginTop: spacing.sm,
  },
  ingredientsRefItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 4,
  },
  ingredientsRefQty: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    width: 80,
  },
  ingredientsRefName: {
    fontSize: fontSize.sm,
    flex: 1,
  },
  nutritionSection: {
    marginBottom: spacing.xl,
  },
  estimateNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  estimateNoticeCopy: {
    flex: 1,
  },
  estimateNoticeTitle: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginBottom: 2,
  },
  estimateNoticeText: {
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  emptyNutritionState: {
    alignItems: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
  },
  emptyNutritionIcon: {
    fontSize: 48,
    marginBottom: spacing.md,
  },
  emptyNutritionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  emptyNutritionText: {
    fontSize: fontSize.md,
    textAlign: 'center',
  },
  nutritionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.md,
  },
  nutritionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  nutritionItem: {
    width: '48%',
    padding: spacing.md,
    borderRadius: radius.md,
    alignItems: 'center',
  },
  nutritionValue: {
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
  },
  nutritionLabel: {
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
  },
  equipmentSection: {
    marginTop: spacing.md,
  },
  equipmentList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  equipmentItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  equipmentText: {
    fontSize: fontSize.sm,
  },
  addToGroceryButton: {
    minHeight: 48, borderWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    marginTop: spacing.lg,
  },
  addToGroceryText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  // Nutrition total card styles (similar to cost card)
  nutritionTotalCard: {
    marginBottom: spacing.xl,
  },
  nutritionTotalBox: {
    padding: spacing.xl,
    borderRadius: radius.lg,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  nutritionTotalLabel: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  nutritionTotalValue: {
    fontSize: 36,
    fontWeight: fontWeight.bold,
  },
  nutritionScaledNote: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
  },
  nutritionTotalMetaRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  nutritionTotalMetaItem: {
    flex: 1,
    padding: spacing.md,
    borderRadius: radius.md,
    alignItems: 'center',
  },
  nutritionTotalMetaValue: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
  },
  nutritionTotalMetaLabel: {
    fontSize: fontSize.sm,
  },
  // Cost tab styles
  costPanel: { paddingHorizontal: 16, paddingTop: 4 },
  costSummaryCard: {
    marginBottom: spacing.lg,
  },
  costTotalBox: {
    padding: spacing.xl,
    borderRadius: radius.lg,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  costTotalLabel: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  costTotalValue: {
    fontSize: 36,
    fontWeight: fontWeight.bold,
  },
  costScaledNote: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: fontSize.sm,
    marginTop: spacing.xs,
  },
  costMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  costMetaItem: {
    flexGrow: 1,
    flexBasis: 130,
    padding: spacing.md,
    borderRadius: radius.md,
    alignItems: 'center',
  },
  costMetaValue: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.xs,
  },
  costMetaValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  costMetaLabel: {
    fontSize: fontSize.sm,
  },
  costBreakdownSection: {
    marginBottom: spacing.lg,
  },
  costBreakdownTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.md,
  },
  costItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingVertical: 12,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  costItemLeft: {
    flex: 1,
  },
  costItemName: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  costItemQty: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  costItemPrice: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  // Similar Recipes Section
  similarSection: {
    paddingHorizontal: spacing.md,
  },
  similarTitle: {
    flex: 1,
    marginTop: 0,
    marginBottom: 0,
  },
  similarScroll: {
    paddingRight: spacing.md,
    gap: spacing.sm,
  },
  similarCard: {
    borderRadius: 14,
    borderWidth: 0,
    overflow: 'hidden',
  },
  similarImage: {
    width: '100%',
    height: 100,
  },
  similarCardContent: {
    padding: spacing.sm,
    minHeight: 76,
    justifyContent: 'space-between',
  },
  similarCardTitle: {
    fontSize: 16,
    fontFamily: fontFamily.display,
    lineHeight: 21,
  },
  similarCardMeta: {
    fontSize: fontSize.xs,
    lineHeight: 16,
  },
});

export default function RecipeDetailScreen() {
  return <PublishingConfirmationProvider><RecipeDetailScreenRoute /></PublishingConfirmationProvider>;
}
