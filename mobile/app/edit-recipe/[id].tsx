import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { TextInput } from '@/components/Themed';
import { useRecipeQueryClient as useQueryClient } from '@/hooks/useRecipeQuery';
import { useRecipeQuery as useQuery, useRecipeMutation as useMutation } from '@/hooks/useRecipeQuery';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { askForAccess } from '@/lib/photoAccess';
import { isSharedCopy, SHARED_COPY_PUBLISH_NOTE } from '@/lib/recipeShare';
import { recoverFailedCaptureSave } from '@/lib/captureSaveRecovery';
import { importInbox } from '@/lib/importInbox';
import { useImportInbox } from '@/hooks/useImportInbox';
import { invalidateCreatedRecipeQueries } from '@/hooks/useRecipes';
import type { CapturedRecipeSaveInput } from '@/lib/captureSave';
import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { applyCaptureEdits } from '@/lib/captureRecipeEdits';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { captureSaveFailure } from '@/lib/captureSaveFailure';
import { NutritionPanel } from '@/components/NutritionPanel';
import { hasNutritionValues, normalizeNutritionValues } from '@/lib/nutritionPresentation';
import type { NutritionEstimateValues } from '@/lib/api';
/**
 * Edit Recipe Screen
 * 
 * Allows users to edit an existing recipe.
 * For extracted recipes, saves the original on first edit.
 */

import type { QuantityEstimate, Recipe, SiteSuggestion } from '@/types/recipe';
import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useAuth } from '@clerk/expo';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Image,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  View as RNView,
  ActivityIndicator,
} from 'react-native';
import { useRouter, Stack, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import Ionicons from '@/components/Icon';
import { formatIngredientAmount, spokenQuantity } from '@/lib/quantityPresentation';
import { hasStatedIngredientAmount } from '@/lib/recipeTrust';


import { Card, View, Text, useColors } from '@/components/Themed';
import { api } from '@/lib/api';
import { getApiErrorMessage } from '@/lib/apiErrorMessage';
import {
  getRecipeFieldReviewProgress,
  isRecipePathVerified,
  usesRecipeFieldReview,
  type IngredientFieldReview,
} from '@/lib/recipeFieldReview';
import { formatPublishDisclosure, getPublishDisclosure } from '@/lib/recipePublishing';
import { useKeepEdits } from '@/hooks/useKeepEdits';
import { EquipmentField } from '@/components/EquipmentField';
import { equipmentFromText, equipmentText } from '@/lib/recipeEquipment';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { showToast } from '@/lib/toast';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';

interface IngredientInput {
  id: string;
  componentId: string;
  name: string;
  quantity: string;
  unit: string;
  notes: string;
  estimatedCost?: number | null;
  quantityEstimate?: QuantityEstimate | null;
  siteSuggestion?: SiteSuggestion | null;
  /** The fields as they were before a site suggestion was used, for an exact undo. */
  beforeSiteSuggestion?: Pick<IngredientInput, 'quantity' | 'unit' | 'confirmedNoAmount' | 'reviewedFields'> | null;
  confirmedNoAmount?: boolean;
  reviewedFields: IngredientFieldReview;
}

/** The amount fields hold exactly the linked-site suggestion. */
function isUsingSiteSuggestion(ingredient: IngredientInput): boolean {
  const suggestion = ingredient.siteSuggestion;
  return !!suggestion && ingredient.quantity.trim() === suggestion.quantity
    && ingredient.unit.trim() === (suggestion.unit?.trim() ?? '');
}

interface StepInput {
  id: string;
  componentId: string;
  text: string;
  reviewed: boolean;
}

interface ComponentInput {
  id: string;
  name: string;
  notes: string;
}

type EditRecipeData = Parameters<typeof api.editRecipe>[1];

interface EditSnapshot {
  captureRequest?: Omit<CapturedRecipeSaveInput, "requestGuard">;
  data: EditRecipeData;
  imageUri: string | null;
  publishingPreview: string | null;
  reviewProgress: ReturnType<typeof getRecipeFieldReviewProgress> | null;
}

const UNREVIEWED_INGREDIENT_FIELDS: IngredientFieldReview = {
  name: false,
  quantity: false,
  unit: false,
};

// Common unit options including "to taste" style options
const UNIT_OPTIONS = [
  '', // Empty for custom input
  'to taste',
  'pinch',
  'dash',
  'tsp',
  'tbsp',
  'cup',
  'oz',
  'lb',
  'g',
  'kg',
  'ml',
  'L',
  'piece',
  'slice',
  'clove',
  'can',
  'package',
];

function EditRecipeScreenContent() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useAuth();
  const generation = useRecipeOwnerGeneration();
  return <EditRecipeForm key={`${generation}:${userId ?? 'signed-out'}:${id}`} owner={userId} />;
}

export function EditRecipeForm({ owner, capture }: { owner: string | null | undefined; capture?: { id: string; ownerId: string; recipe: Recipe; originalPages?: import('@/lib/api').RecipeImageUpload[]; resume?: boolean; guard: () => void } }) {
  const router = useRouter();
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const scrollRef = useRef<ScrollView>(null), goToEquipment = useRef(focus === 'equipment');
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const queryClient = useQueryClient();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const guard = () => { if (!alive.current || !owner) throw new Error('Account changed; reopen this recipe.'); capture?.guard(); };

  // Form state
  const [title, setTitle] = useState('');
  const [servings, setServings] = useState('');
  const [prepTime, setPrepTime] = useState('');
  const [cookTime, setCookTime] = useState('');
  const [totalTime, setTotalTime] = useState('');
  const [notes, setNotes] = useState('');
  const [equipment, setEquipment] = useState('');
  const [tags, setTags] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null);
  const [newImageUri, setNewImageUri] = useState<string | null>(null);
  
  // Dynamic lists
  const [recipeComponents, setRecipeComponents] = useState<ComponentInput[]>([
    { id: 'component-1', name: 'Main', notes: '' },
  ]);
  const [ingredients, setIngredients] = useState<IngredientInput[]>([
    {
      id: 'ingredient-1',
      componentId: 'component-1',
      name: '',
      quantity: '',
      unit: '',
      notes: '',
      reviewedFields: { ...UNREVIEWED_INGREDIENT_FIELDS },
    },
  ]);
  const [steps, setSteps] = useState<StepInput[]>([
    { id: 'step-1', componentId: 'component-1', text: '', reviewed: false },
  ]);
  const [reviewedScalarPaths, setReviewedScalarPaths] = useState<Set<string>>(new Set());
  const [nutritionRecalculated, setNutritionRecalculated] = useState(false);
  const [nutritionModel, setNutritionModel] = useState<string | null>(null);
  const [estimateInputsChanged, setEstimateInputsChanged] = useState(false);
  
  // AI feature states
  const [isGeneratingTags, setIsGeneratingTags] = useState(false);
  const [isEstimatingNutrition, setIsEstimatingNutrition] = useState(false);
  const [estimatedNutrition, setEstimatedNutrition] = useState<NutritionEstimateValues | null>(null);
  const [estimatedNutritionTotal, setEstimatedNutritionTotal] = useState<NutritionEstimateValues | null>(null);
  const [nutritionBasis, setNutritionBasis] = useState<'source' | 'recipe_servings' | 'whole_recipe'>('recipe_servings');
  const [nutritionAssumptions, setNutritionAssumptions] = useState<string[]>([]);
  const nutritionInputFingerprint = JSON.stringify({ servings, ingredients: ingredients.map(({ name, quantity, unit }) => ({ name, quantity, unit })) });
  const latestNutritionInputs = useRef(nutritionInputFingerprint);
  latestNutritionInputs.current = nutritionInputFingerprint;

  // Fetch existing recipe
  const { data: loadedRecipe, isLoading: isLoadingRecipe, isError, refetch } = useQuery({
    queryKey: ['recipe', id, owner],
    queryFn: ({ signal }) => api.getRecipe(id!, signal, guard),
    enabled: !!id && !!owner && !capture,
  });
  const [draftRecipe, setDraftRecipe] = useState<Recipe | null>(null);
  const recipe = capture?.recipe ?? draftRecipe ?? loadedRecipe;
  useEffect(() => { if (!draftRecipe && loadedRecipe) setDraftRecipe(loadedRecipe); }, [draftRecipe, loadedRecipe]);
  const newerRecipeAvailable = !!draftRecipe && !!loadedRecipe
    && (draftRecipe.content_revision ?? 1) !== (loadedRecipe.content_revision ?? 1);

  // Check if recipe has original version
  const { data: originalStatus } = useQuery({
    queryKey: ['recipe-original', id, owner],
    queryFn: ({ signal }) => api.checkHasOriginal(id!, signal, guard),
    enabled: !!id && !!owner && !capture,
  });

  // What the form held once the recipe was in it. Anything different is hers, and leaving asks first.
  // Which fields she has touched only counts where a review saves it, so a typo put right is no change.
  const reviewing = usesRecipeFieldReview(recipe?.extraction_evidence);
  const form = JSON.stringify([title, servings, prepTime, cookTime, totalTime, notes, equipment, tags, isPublic, newImageUri, recipeComponents, ingredients, steps,
    estimatedNutrition, estimatedNutritionTotal, nutritionRecalculated, reviewing && [...reviewedScalarPaths]],
    (key, value) => value == null || value === false || key === 'beforeSiteSuggestion' || (!reviewing && (key === 'reviewed' || key === 'reviewedFields')) ? undefined : value);
  const [loadedForm, setLoadedForm] = useState<string | null>(null);
  const filling = useRef(false);
  // Before the effect that fills the form, so this reads the values that one set, a render later.
  useEffect(() => { if (filling.current) { filling.current = false; setLoadedForm(form); } });
  const edits = useKeepEdits(!capture && loadedForm !== null && loadedForm !== form);

  // Pre-populate form when recipe loads
  useEffect(() => {
    if (recipe?.extracted) {
      filling.current = true;
      const extracted = recipe.extracted;
      const times = extracted.times || {};
      const nutrition = extracted.nutrition?.perServing || {};
      const evidence = recipe.extraction_evidence;
      
      setTitle(extracted.title || '');
      setServings(extracted.servings?.toString() || '');
      setPrepTime(times.prep || '');
      setCookTime(times.cook || '');
      setTotalTime(times.total || '');
      setNotes(extracted.notes || '');
      setEquipment(equipmentText(extracted.equipment));
      setTags((extracted.tags || []).join(', '));
      setIsPublic(recipe.is_public);
      setThumbnailUrl(recipe.thumbnail_url || null);
      setNewImageUri(null);
      setEstimateInputsChanged(false);
      setNutritionRecalculated(false);
      setNutritionModel(extracted.derivedData?.nutrition?.model || null);
      setReviewedScalarPaths(new Set(
        ['title', 'servings', 'times.prep', 'times.cook', 'times.total']
          .filter(path => isRecipePathVerified(evidence, path)),
      ));
      
      // Zero is a valid nutrient value. Preserve whole-recipe estimates too.
      if (hasNutritionValues(nutrition)) {
        setEstimatedNutrition(Object.fromEntries(Object.entries(nutrition).filter(([, value]) => typeof value === 'number')));
      } else setEstimatedNutrition(null);
      const whole = extracted.nutrition?.total;
      setEstimatedNutritionTotal(whole ? Object.fromEntries(Object.entries(whole).filter(([, value]) => typeof value === 'number')) : null);
      setNutritionBasis(extracted.nutrition?.servingBasis ?? 'recipe_servings');
      setNutritionAssumptions(extracted.nutrition?.assumptions ?? []);

      // Normalize legacy flat recipes once, then keep component associations intact.
      const components = extracted.components?.length
        ? extracted.components
        : [{ name: 'Main', ingredients: extracted.ingredients || [], steps: extracted.steps || [] }];
      const componentInputs = components.map((component: any, index: number) => ({
        id: `component-${index + 1}`,
        name: component.name || `Part ${index + 1}`,
        notes: component.notes || '',
      }));
      setRecipeComponents(componentInputs);
      const allIngredients = components.flatMap((component: any, componentIndex: number) =>
        (component.ingredients || []).map((ingredient: any, ingredientIndex: number) => ({
          ingredient,
          componentId: componentInputs[componentIndex].id,
          evidencePrefix: `components.${componentIndex}.ingredients.${ingredientIndex}`,
        }))
      );
      
      setIngredients(allIngredients.length > 0
        ? allIngredients.map(({ ingredient, componentId, evidencePrefix }: any, idx: number) => ({
          id: `ingredient-${idx + 1}`,
          componentId,
          name: ingredient.name || '',
          quantity: ingredient.quantity == null ? '' : String(ingredient.quantity),
          unit: ingredient.unit || '',
          notes: ingredient.notes || '',
          quantityEstimate: ingredient.quantityEstimate,
          siteSuggestion: ingredient.siteSuggestion,
          estimatedCost: ingredient.estimatedCost ?? null,
          reviewedFields: {
            name: isRecipePathVerified(evidence, `${evidencePrefix}.name`),
            quantity: isRecipePathVerified(evidence, `${evidencePrefix}.quantity`),
            unit: isRecipePathVerified(evidence, `${evidencePrefix}.unit`),
          },
        }))
        : [{
          id: 'ingredient-1',
          componentId: componentInputs[0].id,
          name: '',
          quantity: '',
          unit: '',
          notes: '',
          estimatedCost: null,
          reviewedFields: { ...UNREVIEWED_INGREDIENT_FIELDS },
        }]);
      
      // Get steps from components or legacy field
      const allSteps = components.flatMap((component: any, componentIndex: number) =>
        (component.steps || []).map((text: string, stepIndex: number) => ({
          text,
          componentId: componentInputs[componentIndex].id,
          evidencePath: `components.${componentIndex}.steps.${stepIndex}`,
        }))
      );
      
      setSteps(allSteps.length > 0
        ? allSteps.map((step: any, idx: number) => ({
          id: `step-${idx + 1}`,
          componentId: step.componentId,
          text: step.text,
          reviewed: isRecipePathVerified(evidence, step.evidencePath),
        }))
        : [{ id: 'step-1', componentId: componentInputs[0].id, text: '', reviewed: false }]);
    }
  }, [recipe]);

  const inbox = useImportInbox();
  const localDraft = usePrivateRecipeDraft(capture?.ownerId ?? null, 'recovery', {
    originalPages: capture?.originalPages, recipe: capture?.recipe, captureId: capture?.id, title, servings, prepTime, cookTime, totalTime, notes, equipment, tags, isPublic,
    recipeComponents, ingredients, steps,
  }, !!capture && !!title, saved => {
    if (!saved.ingredients) return;
    setTitle(saved.title); setServings(saved.servings); setPrepTime(saved.prepTime); setCookTime(saved.cookTime);
    setTotalTime(saved.totalTime); setNotes(saved.notes); setTags(saved.tags); if (saved.equipment !== undefined) setEquipment(saved.equipment); setIsPublic(saved.isPublic);
    setRecipeComponents(saved.recipeComponents); setIngredients(saved.ingredients); setSteps(saved.steps);
  });

  useEffect(() => { if (capture && localDraft.available?.captureId === capture.id) localDraft.resume(); }, [capture?.resume, localDraft.available]);

  const createEditSnapshot = (): EditSnapshot => {
    // Capture and validate one immutable version of the form. The publishing
    // preview and final mutation must describe the exact same recipe state.
    const validIngredients = ingredients
      .filter(ing => ing.name.trim())
      .map(ing => ({
        name: ing.name.trim(),
        quantity: ing.quantity.trim() || null,
        unit: ing.unit.trim() || null,
        notes: ing.notes.trim() || null,
        quantityEstimate: ing.quantity.trim() ? null : ing.quantityEstimate,
        siteSuggestion: hasStatedIngredientAmount(ing.quantity) ? null : ing.siteSuggestion,
      }));

    const validSteps = steps
      .filter(step => step.text.trim())
      .map(step => step.text.trim());

    const validComponents = recipeComponents
      .map(component => ({
        name: component.name.trim() || 'Main',
        notes: component.notes.trim() || null,
        ingredients: ingredients
          .filter(ingredient => ingredient.componentId === component.id && ingredient.name.trim())
          .map(ingredient => ({
            name: ingredient.name.trim(),
            quantity: ingredient.quantity.trim() || null,
            unit: ingredient.unit.trim() || null,
            notes: ingredient.notes.trim() || null,
            quantityEstimate: ingredient.quantity.trim() ? null : ingredient.quantityEstimate,
            siteSuggestion: hasStatedIngredientAmount(ingredient.quantity) ? null : ingredient.siteSuggestion,
            estimatedCost: ingredient.estimatedCost ?? null,
          })),
        steps: steps
          .filter(step => step.componentId === component.id && step.text.trim())
          .map(step => step.text.trim()),
      }))
      .filter(component => component.ingredients.length > 0 || component.steps.length > 0);

    const tagList = tags
      .split(',')
      .map(t => t.trim())
      .filter(t => t);

    const fieldReviewEnabled = usesRecipeFieldReview(recipe?.extraction_evidence);
    const reviewProgress = fieldReviewEnabled
      ? getRecipeFieldReviewProgress({
        title,
        servings,
        prepTime,
        cookTime,
        totalTime,
        reviewedScalarPaths,
        components: recipeComponents,
        ingredients,
        steps,
      })
      : null;

    const data: EditRecipeData = {
      title: title.trim(),
      servings: servings ? parseInt(servings, 10) : null,
      prep_time: prepTime.trim() || null,
      cook_time: cookTime.trim() || null,
      total_time: totalTime.trim() || null,
      components: validComponents,
      ingredients: validIngredients,
      steps: validSteps,
      equipment: equipmentFromText(equipment),
      notes: notes.trim() || null,
      tags: tagList.length > 0 ? tagList : null,
      is_public: isPublic,
      nutrition: estimatedNutrition,
      nutrition_total: estimatedNutritionTotal,
      nutrition_serving_basis: nutritionBasis,
      nutrition_assumptions: nutritionAssumptions,
      nutrition_recalculated: nutritionRecalculated,
      nutrition_model: nutritionModel,
    };

    if (fieldReviewEnabled) {
      if (!Number.isInteger(recipe?.content_revision) || Number(recipe?.content_revision) < 1) {
        throw new Error('Review details are out of date. Close this screen and try again.');
      }
      data.review_content_revision = Number(recipe?.content_revision);
      data.verified_paths = reviewProgress?.verifiedPaths || [];
    }

    const previewRecipe = recipe ? {
      ...recipe,
      extracted: {
        ...recipe.extracted,
        title: data.title || recipe.extracted.title,
        components: validComponents,
        equipment: data.equipment ?? recipe.extracted.equipment,
      },
      thumbnail_url: newImageUri || thumbnailUrl,
    } : null;

    return {
      data,
      captureRequest: capture ? JSON.parse(JSON.stringify({ capture_id: capture.id, original_pages: capture.originalPages, source_type: capture.recipe.source_type === 'text' ? 'text' : 'photo', is_public: data.is_public, extracted: applyCaptureEdits(capture.recipe.extracted, data) })) : undefined,
      imageUri: newImageUri,
      publishingPreview: previewRecipe
        ? formatPublishDisclosure(getPublishDisclosure(previewRecipe))
        : null,
      reviewProgress,
    };
  };

  // Edit recipe mutation
  const editMutation = useMutation({
    mutationFn: ({ data, imageUri, captureRequest }: EditSnapshot) => {
      guard();
      if (capture) {
        if (!captureRequest) throw new Error('Missing capture snapshot');
        return api.saveCapturedRecipe({ ...captureRequest, requestGuard: guard });
      }
      return api.editRecipe(id!, data, imageUri, guard);
    },
    onSuccess: async (updatedRecipe) => {
      if (capture) {
        guard();
        invalidateCreatedRecipeQueries(queryClient, updatedRecipe.id);
        const matching = inbox.entries.find(entry => entry.id === capture.id && entry.ownerId === capture.ownerId);
        if (matching) { await importInbox.patch(capture.id, { state: 'accepted', recipeId: updatedRecipe.id, error: undefined }); guard(); }
        await localDraft.finish(); await privateRecipeDrafts.remove(privateRecipeDrafts.lease(capture.ownerId), capture.recipe.source_type === 'text' ? 'paste' : 'scan'); guard(); router.replace(`/recipe/${updatedRecipe.id}`);
        showToast({ message: 'Recipe saved', tone: 'success' }); return;
      }
      // Retire reads started before the save, then replace every current-owner
      // detail variant before navigating. A reopened editor pins this snapshot.
      await queryClient.cancelQueries({ queryKey: ['recipe', id] });
      queryClient.setQueriesData<Recipe>({ queryKey: ['recipe', id] }, updatedRecipe);
      // Invalidate recipe queries to refresh
      queryClient.invalidateQueries({ queryKey: ['recipes'] });
      queryClient.invalidateQueries({ queryKey: ['recipe', id] });
      queryClient.invalidateQueries({ queryKey: ['recipe-original', id] });
      // Also invalidate version history (new version was created)
      queryClient.invalidateQueries({ queryKey: ['recipeVersions', 'list', id] });
      queryClient.invalidateQueries({ queryKey: ['recipeVersions', 'count', id] });
      if (!alive.current) return;
      
      if (updatedRecipe.review_state === 'source_incomplete') {
        // Kept private as a draft: an outcome to read, not a passing confirmation.
        Alert.alert('Saved', 'Saved as a private draft. Add the missing ingredients or instructions whenever you’re ready.', [
          { text: 'OK', onPress: () => { void edits.allowLeave().then(() => { if (alive.current) router.back(); }); } },
        ]);
        return;
      }
      await edits.allowLeave();
      router.back();
      showToast({ message: 'Recipe updated', tone: 'success' });
    },
    onError: async (error: unknown, snapshot: EditSnapshot) => {
      if (!alive.current) return;
      if (capture && captureSaveFailure(error).kind !== 'invalid') {
        router.replace(await recoverFailedCaptureSave(error, snapshot.captureRequest!, capture, guard, localDraft.leave));
        return;
      }
      Alert.alert('Couldn’t save recipe', getApiErrorMessage(error, 'Failed to update recipe'));
    },
  });

  // Restore original mutation
  const restoreMutation = useMutation({
    mutationFn: () => api.restoreOriginalRecipe(id!, guard),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ['recipes'] });
      queryClient.invalidateQueries({ queryKey: ['recipe', id] });
      queryClient.invalidateQueries({ queryKey: ['recipe-original', id] });
      // Also invalidate version history
      queryClient.invalidateQueries({ queryKey: ['recipeVersions', 'list', id] });
      queryClient.invalidateQueries({ queryKey: ['recipeVersions', 'count', id] });
      if (!alive.current) return;
      
      await edits.allowLeave();
      router.back();
      showToast({ message: 'Restored the original version', tone: 'success' });
    },
    onError: (error: Error) => {
      if (!alive.current) return;
      Alert.alert('Couldn’t restore the original', error.message || 'Your recipe wasn’t changed. Please try again.');
    },
  });

  const approvedPublishingPreview = useRef<string | null>(null);

  const publishPreview = () => {
    try {
      return createEditSnapshot().publishingPreview;
    } catch {
      return null;
    }
  };

  const submitEdit = async () => {
    if (!alive.current) return;
    Keyboard.dismiss();
    let snapshot: EditSnapshot;
    try {
      snapshot = createEditSnapshot();
    } catch (error) {
      Alert.alert('Check this recipe', error instanceof Error ? error.message : 'Some details couldn’t be prepared for saving.');
      return;
    }

    if (snapshot.data.is_public && (capture || !recipe?.is_public) && (!snapshot.publishingPreview || approvedPublishingPreview.current !== snapshot.publishingPreview)) {
      if (!snapshot.publishingPreview) return;
      if (!(await requestPublishing(snapshot.publishingPreview))) {
        if (!didChoosePrivate()) return;
        approvedPublishingPreview.current = null;
        setIsPublic(false);
        snapshot = { ...snapshot, data: { ...snapshot.data, is_public: false },
          captureRequest: snapshot.captureRequest ? { ...snapshot.captureRequest, is_public: false } : undefined };
      } else {
        approvedPublishingPreview.current = snapshot.publishingPreview;
      }
    }
    if (alive.current) editMutation.mutate(snapshot);
  };

  const handleSubmit = () => {
    if (capture && (!localDraft.ready || localDraft.available)) { Alert.alert('Private draft', 'Wait for your draft to load, then Resume or Discard it.'); return; }
    if (newerRecipeAvailable) {
      Alert.alert('Recipe changed', 'Your edits are still here. Reload the latest recipe before saving.');
      return;
    }
    if (!title.trim()) {
      Alert.alert('Missing Title', 'Please enter a recipe title.');
      return;
    }
    
    void submitEdit();
  };

  const handleRestoreOriginal = () => {
    Alert.alert(
      'Restore Original',
      `This will put back the recipe as it was first imported. The last saved version stays in Version history.${loadedForm !== null && loadedForm !== form ? ' The changes you haven’t saved are lost.' : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { 
          text: 'Restore', 
          style: 'destructive',
          onPress: () => restoreMutation.mutate()
        },
      ]
    );
  };

  const handleSuggestTags = async () => {
    const validIngredients = ingredients.filter(i => i.name.trim());
    if (validIngredients.length === 0) {
      Alert.alert('Add Ingredients First', 'Please add some ingredients before suggesting tags.');
      return;
    }

    setIsGeneratingTags(true);
    try {
      const ingredientNames = validIngredients.map(i => i.name.trim());
      const recipeTitle = title.trim() || 'Untitled Recipe';
      
      const response = await api.suggestTags(recipeTitle, ingredientNames);
      setTags(response.tags.join(', '));
    } catch (error) {
      Alert.alert('Couldn’t suggest tags', 'Please try again in a moment.');
    } finally {
      setIsGeneratingTags(false);
    }
  };

  const handleEstimateNutrition = async () => {
    const validIngredients = ingredients.filter(i => i.name.trim());
    if (validIngredients.length === 0) {
      Alert.alert('Add Ingredients First', 'Please add some ingredients before estimating nutrition.');
      return;
    }

    const requestedInputs = nutritionInputFingerprint;
    setIsEstimatingNutrition(true);
    try {
      const ingredientStrings = validIngredients.map(i => {
        const qty = i.quantity ? `${i.quantity} ` : '';
        const unit = i.unit ? `${i.unit} ` : '';
        return `${qty}${unit}${i.name}`.trim();
      });
      
      const servingsNum = servings ? Number(servings) : null;
      
      const response = await api.estimateNutrition(ingredientStrings, servingsNum);
      if (latestNutritionInputs.current !== requestedInputs) return;
      
      setEstimatedNutrition(hasNutritionValues(response.nutrition) ? response.nutrition : null);
      setEstimatedNutritionTotal(response.total ?? null);
      setNutritionBasis(response.servingBasis ?? (servingsNum ? 'recipe_servings' : 'whole_recipe'));
      setNutritionAssumptions(response.assumptions ?? []);
      setNutritionRecalculated(true);
      setNutritionModel(response.model);
      setEstimateInputsChanged(false);
    } catch (error) {
      Alert.alert('Couldn’t estimate nutrition', 'Please try again in a moment.');
    } finally {
      setIsEstimatingNutrition(false);
    }
  };

  // Image picker functions
  const handlePickImage = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      askForAccess('photos');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.8,
    });

    if (!result.canceled && result.assets[0]) {
      setNewImageUri(result.assets[0].uri);
    }
  };

  const handleTakePhoto = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      askForAccess('camera');
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.8,
    });

    if (!result.canceled && result.assets[0]) {
      setNewImageUri(result.assets[0].uri);
    }
  };

  const showImageOptions = () => {
    const hasImage = newImageUri || thumbnailUrl;
    Alert.alert('Recipe Photo', 'Choose an option', [
      { text: 'Take Photo', onPress: handleTakePhoto },
      { text: 'Choose from Library', onPress: handlePickImage },
      ...(hasImage ? [{ 
        text: 'Remove Photo', 
        onPress: () => {
          setNewImageUri(null);
          setThumbnailUrl(null);
        }, 
        style: 'destructive' as const 
      }] : []),
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  // Ingredient helpers
  const addIngredient = (componentId: string) => {
    const newId = `ingredient-${Date.now()}`;
    setIngredients([...ingredients, {
      id: newId,
      componentId,
      name: '',
      quantity: '',
      unit: '',
      notes: '',
      estimatedCost: null,
      reviewedFields: { ...UNREVIEWED_INGREDIENT_FIELDS },
    }]);
    setEstimateInputsChanged(true);
    setNutritionRecalculated(false);
  };

  const updateIngredient = (
    id: string,
    field: 'name' | 'quantity' | 'unit' | 'notes',
    value: string,
  ) => {
    setIngredients(current => current.map(ingredient => {
      if (ingredient.id !== id) return ingredient;
      if (field === 'notes') return { ...ingredient, notes: value };
      return {
        ...ingredient,
        [field]: value,
        quantityEstimate: null,
        // A renamed ingredient is no longer the one the page amount was matched to.
        siteSuggestion: field === 'name' && value !== ingredient.name ? null : ingredient.siteSuggestion,
        // Re-entering the same value is not a change, so undo can still restore.
        beforeSiteSuggestion: value === ingredient[field] ? ingredient.beforeSiteSuggestion : null,
        confirmedNoAmount: field === 'quantity' ? false : ingredient.confirmedNoAmount,
        reviewedFields: { ...ingredient.reviewedFields, [field]: true },
      };
    }));
    setEstimateInputsChanged(true);
    setNutritionRecalculated(false);
  };

  const useIngredientEstimate = (id: string) => {
    setIngredients(current => current.map(ingredient => {
      if (ingredient.id !== id || !ingredient.quantityEstimate) return ingredient;
      const suggestedUnit = ingredient.quantityEstimate.unit?.trim() || '';
      return {
        ...ingredient,
        quantity: ingredient.quantityEstimate.quantity,
        unit: suggestedUnit || ingredient.unit,
        quantityEstimate: null,
        beforeSiteSuggestion: null,
        confirmedNoAmount: false,
        reviewedFields: {
          ...ingredient.reviewedFields,
          quantity: true,
          ...(suggestedUnit ? { unit: true } : {}),
        },
      };
    }));
    setEstimateInputsChanged(true);
    setNutritionRecalculated(false);
  };

  // Toggle a linked-site amount in place. The estimate stays until save so the
  // card keeps its layout; saving a stated amount drops both suggestions.
  const toggleSiteSuggestion = (id: string) => {
    setIngredients(current => current.map(ingredient => {
      const suggestion = ingredient.siteSuggestion;
      if (ingredient.id !== id || !suggestion) return ingredient;
      if (isUsingSiteSuggestion(ingredient)) {
        return { ...ingredient, quantity: '', ...ingredient.beforeSiteSuggestion, beforeSiteSuggestion: null };
      }
      return {
        ...ingredient,
        beforeSiteSuggestion: {
          quantity: ingredient.quantity,
          unit: ingredient.unit,
          confirmedNoAmount: ingredient.confirmedNoAmount,
          reviewedFields: ingredient.reviewedFields,
        },
        quantity: suggestion.quantity,
        // The amount is used as shown: a unitless suggestion clears an old unit; undo restores it.
        unit: suggestion.unit?.trim() || '',
        confirmedNoAmount: false,
        reviewedFields: {
          ...ingredient.reviewedFields,
          quantity: true,
          ...(suggestion.unit?.trim() ? { unit: true } : {}),
        },
      };
    }));
    setEstimateInputsChanged(true);
    setNutritionRecalculated(false);
  };

  const confirmNoIngredientAmount = (id: string) => {
    if (capture) return;
    setIngredients(current => current.map(ingredient => {
      if (ingredient.id !== id) return ingredient;
      return {
        ...ingredient,
        quantity: '',
        quantityEstimate: null,
        beforeSiteSuggestion: null,
        confirmedNoAmount: true,
        reviewedFields: {
          ...ingredient.reviewedFields,
          quantity: true,
        },
      };
    }));
  };

  const removeIngredient = (id: string) => {
    setIngredients(ingredients.filter(ing => ing.id !== id));
    setEstimateInputsChanged(true);
    setNutritionRecalculated(false);
  };

  // Step helpers
  const addStep = (componentId: string) => {
    const newId = `step-${Date.now()}`;
    setSteps([...steps, { id: newId, componentId, text: '', reviewed: false }]);
  };

  const updateStep = (id: string, text: string) => {
    setSteps(steps.map(step =>
      step.id === id ? { ...step, text, reviewed: true } : step
    ));
  };

  const removeStep = (id: string) => {
    setSteps(steps.filter(step => step.id !== id));
  };

  const addComponent = () => {
    const componentId = `component-${Date.now()}`;
    setRecipeComponents([
      ...recipeComponents,
      { id: componentId, name: `Part ${recipeComponents.length + 1}`, notes: '' },
    ]);
    setIngredients([
      ...ingredients,
      {
        id: `ingredient-${Date.now()}`,
        componentId,
        name: '',
        quantity: '',
        unit: '',
        notes: '',
        estimatedCost: null,
        reviewedFields: { ...UNREVIEWED_INGREDIENT_FIELDS },
      },
    ]);
    setSteps([...steps, { id: `step-${Date.now()}`, componentId, text: '', reviewed: false }]);
  };

  const removeComponent = (componentId: string) => {
    if (recipeComponents.length === 1) return;
    setRecipeComponents(recipeComponents.filter(component => component.id !== componentId));
    setIngredients(ingredients.filter(ingredient => ingredient.componentId !== componentId));
    setSteps(steps.filter(step => step.componentId !== componentId));
  };

  const selectComponent = (title: string, onSelect: (componentId: string) => void) => {
    if (recipeComponents.length === 1) {
      onSelect(recipeComponents[0].id);
      return;
    }
    Alert.alert(title, 'Choose the recipe part this belongs to.', [
      ...recipeComponents.map(component => ({
        text: component.name || 'Unnamed part',
        onPress: () => onSelect(component.id),
      })),
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const componentName = (componentId: string) =>
    recipeComponents.find(component => component.id === componentId)?.name || 'Main';

  const markScalarReviewed = (path: string) => {
    setReviewedScalarPaths(current => new Set(current).add(path));
  };

  const updateReviewedScalar = (
    path: string,
    setter: (value: string) => void,
    value: string,
  ) => {
    setter(value);
    markScalarReviewed(path);
  };

  const handlePublicToggle = async () => {
    if (isSharedCopy(recipe)) return;
    if (isPublic) {
      Alert.alert(
        'Review public recipe',
        recipe
          ? `${formatPublishDisclosure(getPublishDisclosure(recipe))}\n\nMaking it private will remove it from Discover when you save.`
          : 'Making it private will remove it from Discover when you save.',
        [
          { text: 'Keep public', style: 'cancel' },
          { text: 'Make private', style: 'destructive', onPress: () => { approvedPublishingPreview.current = null; setIsPublic(false); } },
        ],
      );
      return;
    }

    if (!capture && recipe?.is_public) { setIsPublic(true); return; }
    const preview = publishPreview();
    if (preview && await requestPublishing(preview)) {
      approvedPublishingPreview.current = preview;
      setIsPublic(true);
    }
  };

  if (isLoadingRecipe && !capture) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.actionText} />
        <Text style={[styles.loadingText, { color: colors.textMuted }]}>Loading recipe...</Text>
      </View>
    );
  }
  if (!recipe || !owner) {
    return <View style={styles.loadingContainer}>
      <Text>{owner ? 'Couldn’t load this recipe.' : 'Sign in to edit this recipe.'}</Text>
      {owner && isError && <TouchableOpacity accessibilityRole="button" onPress={() => { void refetch(); }}><Text>Try again</Text></TouchableOpacity>}
      <TouchableOpacity accessibilityRole="button" onPress={() => router.back()}><Text>Go back</Text></TouchableOpacity>
    </View>;
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: capture ? 'Edit captured recipe' : 'Edit Recipe',
          headerRight: () => (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Save"
              accessibilityState={{ busy: editMutation.isPending || isCheckingDisclosure, disabled: editMutation.isPending || isCheckingDisclosure }}
              onPress={handleSubmit}
              disabled={editMutation.isPending || isCheckingDisclosure}
              style={styles.saveButton}
            >
              {editMutation.isPending || isCheckingDisclosure ? (
                <ActivityIndicator size="small" color={colors.actionText} />
              ) : (
                <Text style={[styles.saveButtonText, { color: colors.actionText }]}>
                  Save
                </Text>
              )}
            </TouchableOpacity>
          ),
        }}
      />
      
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View
          style={styles.container}
          pointerEvents={isCheckingDisclosure ? 'none' : 'auto'}
        >
          <ScrollView
            ref={scrollRef}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.xl + pillRoom }]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            {capture && <RecipeDraftNotice draft={localDraft} />}
            {newerRecipeAvailable && <RNView style={{ paddingBottom: spacing.md }} accessibilityRole="alert">
              <Text>This recipe changed elsewhere. Your edits are kept.</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Reload latest recipe" onPress={() => Alert.alert(
                'Reload recipe?', 'This replaces your unsaved changes with the latest saved recipe.', [
                  { text: 'Keep editing', style: 'cancel' },
                  { text: 'Reload', style: 'destructive', onPress: () => {
                    if (alive.current) setDraftRecipe(loadedRecipe ?? null);
                  } },
                ],
              )}><Text style={{ color: colors.actionText }}>Reload latest recipe</Text></TouchableOpacity>
            </RNView>}
            {/* Image Section */}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={newImageUri || thumbnailUrl ? 'Change recipe photo' : 'Add a recipe photo'}
              style={[styles.imageSection, { backgroundColor: colors.backgroundSecondary }]}
              onPress={showImageOptions}
              disabled={Boolean(capture)}
              activeOpacity={0.7}
            >
              {newImageUri || thumbnailUrl ? (
                <>
                  <Image source={{ uri: newImageUri || thumbnailUrl! }} style={styles.recipeImage} />
                  <RNView style={styles.imageOverlay}>
                    <Ionicons name="camera" size={24} color="#FFFFFF" />
                    <Text style={styles.imageOverlayText}>Tap to change</Text>
                  </RNView>
                </>
              ) : (
                <RNView style={styles.imagePlaceholder}>
                  <Ionicons name="camera-outline" size={48} color={colors.textMuted} />
                  <Text style={[styles.imagePlaceholderText, { color: colors.textMuted }]}>
                    Add Photo
                  </Text>
                </RNView>
              )}
            </TouchableOpacity>

            {/* Title */}
            <RNView style={styles.section}>
              <Text style={[styles.label, { color: colors.text }]}>Title *</Text>
              <TextInput
                style={[styles.input, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                value={title}
                onChangeText={value => updateReviewedScalar('title', setTitle, value)}
                placeholder="Recipe name"
                placeholderTextColor={colors.textMuted}
                accessibilityLabel="Recipe title"
              />
            </RNView>

            {/* Meta Info Row */}
            <RNView style={styles.metaRow}>
              <RNView style={styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Servings</Text>
                <TextInput
                  style={[styles.input, styles.smallInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                  value={servings}
                  onChangeText={(value) => {
                    updateReviewedScalar('servings', setServings, value);
                    setEstimateInputsChanged(true);
                    setNutritionRecalculated(false);
                  }}
                  placeholder="4"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="numeric"
                  accessibilityLabel="Recipe servings"
                />
              </RNView>
              <RNView style={styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Total Time</Text>
                <TextInput
                  style={[styles.input, styles.smallInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                  value={totalTime}
                  onChangeText={value => updateReviewedScalar('times.total', setTotalTime, value)}
                  placeholder="30 min"
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel="Total time"
                />
              </RNView>
            </RNView>

            {/* Prep/Cook Time Row */}
            <RNView style={styles.metaRow}>
              <RNView style={styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Prep Time</Text>
                <TextInput
                  style={[styles.input, styles.smallInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                  value={prepTime}
                  onChangeText={value => updateReviewedScalar('times.prep', setPrepTime, value)}
                  placeholder="15 min"
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel="Prep time"
                />
              </RNView>
              <RNView style={styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Cook Time</Text>
                <TextInput
                  style={[styles.input, styles.smallInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                  value={cookTime}
                  onChangeText={value => updateReviewedScalar('times.cook', setCookTime, value)}
                  placeholder="20 min"
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel="Cook time"
                />
              </RNView>
            </RNView>

            {/* Canonical recipe components */}
            <RNView style={styles.section}>
              <RNView style={styles.sectionHeader}>
                <RNView style={styles.sectionHeadingCopy}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>Recipe Parts</Text>
                  <Text style={[styles.sectionHint, { color: colors.textMuted }]}>Keep sauces, fillings, and sides organized.</Text>
                </RNView>
                <TouchableOpacity onPress={addComponent} style={styles.compactAddButton} accessibilityRole="button">
                  <Ionicons name="add" size={18} color={colors.actionText} />
                  <Text style={[styles.compactAddText, { color: colors.actionText }]}>Add part</Text>
                </TouchableOpacity>
              </RNView>
              {recipeComponents.map((component, index) => (
                <Card key={component.id} style={styles.componentEditor}>
                  <RNView style={styles.componentTitleRow}>
                    <Text style={[styles.componentNumber, { color: colors.textSecondary }]}>Part {index + 1}</Text>
                    {recipeComponents.length > 1 && (
                      <TouchableOpacity
                        onPress={() => removeComponent(component.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${component.name || `part ${index + 1}`}`}
                        style={styles.removeButton}
                      >
                        <Ionicons name="trash-outline" size={18} color={colors.error} />
                      </TouchableOpacity>
                    )}
                  </RNView>
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    value={component.name}
                    onChangeText={(name) => setRecipeComponents(recipeComponents.map(item => item.id === component.id ? { ...item, name } : item))}
                    multiline
                    placeholder="e.g., Sauce, Filling, Main"
                    placeholderTextColor={colors.textMuted}
                    accessibilityLabel={`Name for recipe part ${index + 1}`}
                  />
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    value={component.notes}
                    onChangeText={(componentNotes) => setRecipeComponents(recipeComponents.map(item => item.id === component.id ? { ...item, notes: componentNotes } : item))}
                    multiline
                    accessibilityLabel={`Notes for recipe part ${index + 1}`}
                    placeholder="Optional notes for this part"
                    placeholderTextColor={colors.textMuted}
                  />
                </Card>
              ))}
            </RNView>

            {/* Ingredients Section */}
            <RNView style={styles.section}>
              <RNView style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Ingredients *</Text>
              </RNView>
              
              {ingredients.map((ingredient, index) => (
                <Card key={ingredient.id} style={styles.ingredientCard}>
                  {/* Header row with number and delete */}
                  <RNView style={styles.ingredientHeader}>
                    <RNView style={styles.ingredientIdentity}>
                      <RNView style={[styles.ingredientBadge, { backgroundColor: colors.tint + '20' }]}>
                        <Text style={[styles.ingredientBadgeText, { color: colors.actionText }]}>{index + 1}</Text>
                      </RNView>
                      <TouchableOpacity
                        style={[styles.componentPill, { backgroundColor: colors.surface2 }]}
                        onPress={() => selectComponent('Move ingredient', componentId => {
                          // A page amount was matched within one part, so it does not follow the ingredient to another.
                          setIngredients(ingredients.map(item => item.id !== ingredient.id ? item
                            : item.componentId === componentId ? item
                              : { ...item, componentId, siteSuggestion: null, beforeSiteSuggestion: null }));
                        })}
                        accessibilityRole="button"
                        accessibilityLabel={`Recipe part: ${componentName(ingredient.componentId)}`}
                      >
                        <Text style={[styles.componentPillText, { color: colors.textSecondary }]}>
                          {componentName(ingredient.componentId)}
                        </Text>
                        <Ionicons name="chevron-down" size={14} color={colors.textMuted} />
                      </TouchableOpacity>
                    </RNView>
                    {ingredients.length > 1 && (
                      <TouchableOpacity
                        onPress={() => removeIngredient(ingredient.id)}
                        style={styles.removeButton}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ingredient ${index + 1}`}
                      >
                        <Ionicons name="trash-outline" size={18} color={colors.error} />
                      </TouchableOpacity>
                    )}
                  </RNView>
                  
                  {/* Name */}
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    value={ingredient.name}
                    onChangeText={(v) => updateIngredient(ingredient.id, 'name', v)}
                    multiline
                    placeholder="Ingredient name"
                    placeholderTextColor={colors.textMuted}
                    accessibilityLabel={`Ingredient ${index + 1} name`}
                  />
                  
                  {/* Qty + Unit row */}
                  <RNView style={styles.qtyUnitRow}>
                    <TextInput
                      style={[styles.input, styles.ingredientQty, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                      value={ingredient.quantity}
                      onChangeText={(v) => updateIngredient(ingredient.id, 'quantity', v)}
                      placeholder="½"
                      placeholderTextColor={colors.textMuted}
                      accessibilityLabel={`Ingredient ${index + 1} amount`}
                    />
                    <RNView style={[styles.unitPickerContainer, { backgroundColor: colors.background, borderColor: colors.border }]}>
                      <TextInput
                        style={[styles.unitInput, { color: colors.text }]}
                        value={ingredient.unit}
                        onChangeText={(v) => updateIngredient(ingredient.id, 'unit', v)}
                        placeholder="Unit"
                        placeholderTextColor={colors.textMuted}
                        accessibilityLabel={`Ingredient ${index + 1} unit`}
                      />
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Choose a unit for ingredient ${index + 1}`}
                        style={styles.unitDropdownButton}
                        onPress={() => {
                          Alert.alert(
                            'Select Unit',
                            '',
                            [
                              ...UNIT_OPTIONS.map(unit => ({
                                text: unit || '(custom)',
                                onPress: () => updateIngredient(ingredient.id, 'unit', unit),
                              })),
                              { text: 'Cancel', style: 'cancel' },
                            ]
                          );
                        }}
                      >
                        <Ionicons name="chevron-down" size={16} color={colors.textMuted} />
                      </TouchableOpacity>
                    </RNView>
                  </RNView>
                  
                  {ingredient.siteSuggestion && (!hasStatedIngredientAmount(ingredient.quantity) || isUsingSiteSuggestion(ingredient)) && (
                    <RNView style={[styles.estimateSuggestionBox, styles.siteSuggestionRow]}>
                      <Text
                        accessibilityLabel={spokenQuantity(`Suggested amount from ${ingredient.siteSuggestion.site}: ${formatIngredientAmount(ingredient.siteSuggestion.quantity, ingredient.siteSuggestion.unit)}. The post didn’t say this amount.`)}
                        style={{ flex: 1, color: colors.textMuted, fontSize: fontSize.sm }}
                      >
                        {`From ${ingredient.siteSuggestion.site} · ${formatIngredientAmount(ingredient.siteSuggestion.quantity, ingredient.siteSuggestion.unit)}`}
                      </Text>
                      <TouchableOpacity
                        onPress={() => toggleSiteSuggestion(ingredient.id)}
                        style={[styles.useEstimateButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: isUsingSiteSuggestion(ingredient) }}
                        accessibilityLabel={spokenQuantity(`Use ${formatIngredientAmount(ingredient.siteSuggestion.quantity, ingredient.siteSuggestion.unit)} from ${ingredient.siteSuggestion.site} for ${ingredient.name || `ingredient ${index + 1}`}`)}
                      >
                        <RNView style={styles.siteSuggestionToggle}>
                          <Ionicons name={isUsingSiteSuggestion(ingredient) ? 'checkbox' : 'square-outline'} size={18} color={colors.actionText} />
                          <Text style={{ color: colors.actionText, fontSize: fontSize.sm, fontWeight: '600' }}>Use</Text>
                        </RNView>
                      </TouchableOpacity>
                    </RNView>
                  )}
                  {ingredient.quantityEstimate && (!ingredient.quantity.trim() || isUsingSiteSuggestion(ingredient)) && (
                    <RNView style={styles.estimateSuggestionBox}>
                      <Text accessibilityLabel={spokenQuantity(`Optional AI estimate: ${formatIngredientAmount(ingredient.quantityEstimate.quantity, ingredient.quantityEstimate.unit)}. Leave blank, type your own amount, or use this suggestion.`)} style={{ color: colors.textMuted, fontSize: fontSize.sm }}>
                        {`AI estimate: ${formatIngredientAmount(ingredient.quantityEstimate.quantity, ingredient.quantityEstimate.unit)} (optional suggestion)`}
                      </Text>
                      <RNView style={styles.estimateSuggestionActions}>
                        <TouchableOpacity
                          onPress={() => useIngredientEstimate(ingredient.id)}
                          style={[styles.useEstimateButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                          accessibilityRole="button"
                          accessibilityLabel={`Use AI estimate for ${ingredient.name || `ingredient ${index + 1}`}`}
                        >
                          <Text style={{ color: colors.actionText, fontSize: fontSize.sm, fontWeight: '600' }}>Use suggestion</Text>
                        </TouchableOpacity>
                        {!capture && (
                          <TouchableOpacity
                            onPress={() => confirmNoIngredientAmount(ingredient.id)}
                            style={[styles.useEstimateButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                            accessibilityRole="button"
                            accessibilityLabel={`Confirm this recipe doesn't give an amount for ${ingredient.name || `ingredient ${index + 1}`}`}
                          >
                            <Text style={{ color: colors.textSecondary, fontSize: fontSize.sm, fontWeight: '500' }}>This recipe doesn’t give an amount</Text>
                          </TouchableOpacity>
                        )}
                      </RNView>
                    </RNView>
                  )}
                  {!capture && !ingredient.quantity.trim() && !ingredient.quantityEstimate && ingredient.confirmedNoAmount && (
                    <Text style={{ color: colors.textMuted, fontSize: fontSize.sm }}>
                      Confirmed: this recipe doesn’t give an amount.
                    </Text>
                  )}
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    value={ingredient.notes}
                    onChangeText={(v) => updateIngredient(ingredient.id, 'notes', v)}
                    multiline
                    placeholder="Notes (e.g., diced, room temp)"
                    placeholderTextColor={colors.textMuted}
                    accessibilityLabel={`Ingredient ${index + 1} notes`}
                  />

                </Card>
              ))}
              
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.addButton, { borderColor: colors.tint }]}
                onPress={() => selectComponent('Add ingredient', addIngredient)}
              >
                <Ionicons name="add" size={20} color={colors.actionText} />
                <Text style={[styles.addButtonText, { color: colors.actionText }]}>Add Ingredient</Text>
              </TouchableOpacity>
            </RNView>

            {/* Steps Section */}
            <RNView style={styles.section}>
              <RNView style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Instructions *</Text>
              </RNView>
              
              {steps.map((step, index) => (
                <Card key={step.id} style={styles.stepCard}>
                  <RNView style={styles.ingredientHeader}>
                    <RNView style={styles.ingredientIdentity}>
                      <Text style={[styles.stepNumber, { color: colors.textSecondary }]}>{index + 1}.</Text>
                      <TouchableOpacity
                        style={[styles.componentPill, { backgroundColor: colors.surface2 }]}
                        onPress={() => selectComponent('Move instruction', componentId => {
                          setSteps(steps.map(item => item.id === step.id ? { ...item, componentId } : item));
                        })}
                        accessibilityRole="button"
                        accessibilityLabel={`Recipe part: ${componentName(step.componentId)}`}
                      >
                        <Text style={[styles.componentPillText, { color: colors.textSecondary }]}>{componentName(step.componentId)}</Text>
                        <Ionicons name="chevron-down" size={14} color={colors.textMuted} />
                      </TouchableOpacity>
                    </RNView>
                    {steps.length > 1 && (
                      <TouchableOpacity onPress={() => removeStep(step.id)} style={styles.removeButton}
                        accessibilityRole="button" accessibilityLabel={`Remove instruction ${index + 1}`}>
                        <Ionicons name="close-circle" size={24} color={colors.error} />
                      </TouchableOpacity>
                    )}
                  </RNView>
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    value={step.text} onChangeText={(v) => updateStep(step.id, v)}
                    placeholder="Describe this step..." placeholderTextColor={colors.textMuted}
                    multiline accessibilityLabel={`Instruction ${index + 1}`} />
                </Card>
              ))}
              
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.addButton, { borderColor: colors.tint }]}
                onPress={() => selectComponent('Add instruction', addStep)}
              >
                <Ionicons name="add" size={20} color={colors.actionText} />
                <Text style={[styles.addButtonText, { color: colors.actionText }]}>Add Step</Text>
              </TouchableOpacity>
            </RNView>

            {/* Tags Section */}
            <RNView style={styles.section}>
              <RNView style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Tags</Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  style={[styles.aiButton, { backgroundColor: colors.tint }]}
                  accessibilityLabel="Suggest tags"
                  accessibilityState={{ busy: isGeneratingTags, disabled: isGeneratingTags }}
                  onPress={handleSuggestTags}
                  disabled={isGeneratingTags}
                >
                  {isGeneratingTags ? (
                    <ActivityIndicator size="small" color={colors.onTint} />
                  ) : (
                    <>
                      <Ionicons name="sparkles" size={14} color={colors.onTint} />
                      <Text style={[styles.aiButtonText, { color: colors.onTint }]}>Suggest</Text>
                    </>
                  )}
                </TouchableOpacity>
              </RNView>
              <TextInput
                style={[styles.input, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                value={tags}
                onChangeText={setTags}
                placeholder="dinner, quick, easy (comma separated)"
                placeholderTextColor={colors.textMuted}
              />
            </RNView>

            {/* Nutrition Section */}
            <RNView style={styles.section}>
              <RNView style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Nutrition</Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  style={[styles.aiButton, { backgroundColor: colors.tint }]}
                  accessibilityLabel="Estimate nutrition"
                  accessibilityState={{ busy: isEstimatingNutrition, disabled: isEstimatingNutrition }}
                  onPress={handleEstimateNutrition}
                  disabled={isEstimatingNutrition}
                >
                  {isEstimatingNutrition ? (
                    <ActivityIndicator size="small" color={colors.onTint} />
                  ) : (
                    <>
                      <Ionicons name="calculator" size={14} color={colors.onTint} />
                      <Text style={[styles.aiButtonText, { color: colors.onTint }]}>Estimate</Text>
                    </>
                  )}
                </TouchableOpacity>
              </RNView>
              {estimatedNutrition && estimateInputsChanged && !nutritionRecalculated && (
                <RNView style={[styles.freshnessWarning, { backgroundColor: colors.warning + '14', borderColor: colors.warning }]}>
                  <Ionicons name="alert-circle-outline" size={20} color={colors.warning} />
                  <Text style={[styles.freshnessWarningText, { color: colors.textSecondary }]}>
                    Ingredients or servings changed. Recalculate to refresh this estimate, or save it clearly marked as out of date.
                  </Text>
                </RNView>
              )}
              
              {(estimatedNutrition || estimatedNutritionTotal) ? (
                <NutritionPanel nutrition={{
                  ...(!nutritionRecalculated ? recipe?.extracted.nutrition : {}),
                  perServing: normalizeNutritionValues(estimatedNutrition),
                  total: normalizeNutritionValues(estimatedNutritionTotal),
                  servingBasis: nutritionBasis, assumptions: nutritionAssumptions,
                }} metadata={{ status: estimateInputsChanged ? 'stale' : nutritionRecalculated ? 'current' : recipe?.extracted.derivedData?.nutrition?.status }} isLoading={isEstimatingNutrition} />
              ) : <Text style={[styles.nutritionPlaceholderText, { color: colors.textMuted }]}>Estimate nutrition from your ingredients. Without a serving count, estimates cover the whole recipe.</Text>}
            </RNView>

            <EquipmentField autoFocus={focus === 'equipment'} onLayout={(event) => {
              if (!goToEquipment.current) return;
              goToEquipment.current = false;
              scrollRef.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - spacing.md), animated: false });
            }} value={equipment} onChangeText={setEquipment} styles={{ section: styles.section, label: styles.label,
              input: [styles.input, styles.notesInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }] }} />

            {/* Notes */}
            <RNView style={styles.section}>
              <Text style={[styles.label, { color: colors.text }]}>Notes</Text>
              <TextInput
                style={[styles.input, styles.notesInput, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }]}
                value={notes}
                onChangeText={setNotes}
                placeholder="Additional notes, tips, or variations..."
                placeholderTextColor={colors.textMuted}
                multiline
              />
            </RNView>

            {/* Public Toggle; a copy saved from someone's link stays private (only its cook can publish it). */}
            {isSharedCopy(recipe) ? (
              <RNView style={[styles.toggleRow, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
                accessible accessibilityLabel={`Private recipe. ${SHARED_COPY_PUBLISH_NOTE}`}>
                <RNView style={styles.toggleInfo}>
                  <Ionicons name="lock-closed-outline" size={24} color={colors.textMuted} />
                  <RNView style={styles.toggleTextContainer}>
                    <Text style={[styles.toggleTitle, { color: colors.text }]}>Private Recipe</Text>
                    <Text style={[styles.toggleSubtitle, { color: colors.textMuted }]}>{SHARED_COPY_PUBLISH_NOTE}</Text>
                  </RNView>
                </RNView>
              </RNView>
            ) : (
            <TouchableOpacity
              style={[styles.toggleRow, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
              onPress={handlePublicToggle}
              accessibilityRole="button"
              accessibilityLabel={isPublic ? 'Public in Discover. Tap to make private.' : 'Private recipe. Tap to publish.'}
            >
              <RNView style={styles.toggleInfo}>
                <Ionicons 
                  name={isPublic ? "globe-outline" : "lock-closed-outline"} 
                  size={24} 
                  color={isPublic ? colors.actionText : colors.textMuted} 
                />
                <RNView style={styles.toggleTextContainer}>
                  <Text style={[styles.toggleTitle, { color: colors.text }]}>
                    {isPublic ? 'Public in Discover' : 'Private Recipe'}
                  </Text>
                  <Text style={[styles.toggleSubtitle, { color: colors.textMuted }]}>
                    {isPublic ? 'Others can discover this recipe' : 'Only you can see this recipe'}
                  </Text>
                </RNView>
              </RNView>
              <Ionicons
                name={isPublic ? "checkmark-circle" : "ellipse-outline"}
                size={28}
                color={isPublic ? colors.actionText : colors.textMuted}
              />
            </TouchableOpacity>
            )}

            {/* Restore Original Button (for extracted recipes that have been edited) */}
            {originalStatus?.has_original && (
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.restoreButton, { borderColor: colors.warning }]}
                accessibilityLabel="Restore original version"
                accessibilityState={{ busy: restoreMutation.isPending, disabled: restoreMutation.isPending }}
                onPress={handleRestoreOriginal}
                disabled={restoreMutation.isPending}
              >
                {restoreMutation.isPending ? (
                  <ActivityIndicator size="small" color={colors.warning} />
                ) : (
                  <>
                    <Ionicons name="refresh" size={20} color={colors.warning} />
                    <Text style={[styles.restoreButtonText, { color: colors.warning }]}>
                      Restore Original Version
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.md,
  },
  loadingText: {
    fontSize: fontSize.md,
  },
  scrollContent: {
    padding: spacing.md,
  },
  reviewCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.lg,
    gap: spacing.sm,
  },
  reviewCardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  reviewCardCopy: {
    flex: 1,
  },
  reviewCardTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  reviewCardCount: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginTop: 2,
  },
  reviewCardBody: {
    fontSize: fontSize.sm,
    lineHeight: 19,
  },
  reviewProgressTrack: {
    height: 6,
    borderRadius: radius.full,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  reviewProgressFill: {
    borderRadius: radius.full,
  },
  originalButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderWidth: 1,
    borderRadius: radius.full,
    paddingHorizontal: spacing.sm,
  },
  originalButtonText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  reviewAction: {
    alignSelf: 'flex-start',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.full,
    paddingHorizontal: spacing.sm,
    marginTop: spacing.xs,
  },
  reviewActionText: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  saveButton: {
    paddingHorizontal: spacing.md,
  },
  saveButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  imageSection: {
    height: 200,
    borderRadius: radius.lg,
    marginBottom: spacing.lg,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  recipeImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  imageOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xs,
  },
  imageOverlayText: {
    color: '#FFFFFF',
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  imagePlaceholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xs,
  },
  imagePlaceholderText: {
    fontSize: fontSize.sm,
  },
  section: {
    marginBottom: spacing.lg,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  sectionHeadingCopy: {
    flex: 1,
    paddingRight: spacing.sm,
  },
  sectionHint: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  compactAddButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: spacing.xs,
  },
  compactAddText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  componentEditor: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  componentTitleRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  componentNumber: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
  },
  label: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: fontSize.md,
    textAlignVertical: 'top',
  },
  smallInput: {
    flex: 1,
  },
  metaRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  metaItem: {
    flex: 1,
  },
  ingredientCard: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  ingredientHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  ingredientIdentity: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: spacing.sm,
  },
  componentPill: {
    flexShrink: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  componentPillText: {
    flexShrink: 1,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
  },
  ingredientBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ingredientBadgeText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
  },
  ingredientRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: spacing.sm,
    gap: spacing.xs,
  },
  ingredientInputs: {
    flex: 1,
    gap: spacing.xs,
  },
  ingredientName: {
    flex: 1,
  },
  qtyUnitRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  ingredientQty: {
    width: 80,
  },
  ingredientNotes: {
    flex: 1,
  },
  ingredientReviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  missingAmountText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  unitPickerContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingRight: spacing.xs,
  },
  unitInput: {
    flex: 1,
    padding: spacing.sm,
    fontSize: fontSize.md,
  },
  unitDropdownButton: {
    padding: spacing.xs,
  },
  removeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    borderStyle: 'dashed',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  addButtonText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  stepCard: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    marginBottom: 16,
    gap: 8,
  },
  stepReviewRow: {
    paddingLeft: 76 + spacing.sm,
  },
  stepIdentity: {
    width: 76,
    alignItems: 'flex-start',
  },
  stepComponentButton: {
    maxWidth: 76,
    minHeight: 32,
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.xs,
  },
  stepComponentText: {
    fontSize: 11,
  },
  stepNumber: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
    minWidth: 24,
    paddingTop: 8,
  },
  stepInput: {
    flex: 1,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  notesInput: {
    minHeight: 100,
    textAlignVertical: 'top',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.lg,
  },
  toggleInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flex: 1,
  },
  toggleTextContainer: {
    flex: 1,
  },
  toggleTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  toggleSubtitle: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  aiButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.full,
  },
  aiButtonText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  nutritionCard: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  freshnessWarning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  freshnessWarningText: {
    flex: 1,
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  nutritionRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  nutritionItem: {
    alignItems: 'center',
  },
  nutritionValue: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
  },
  nutritionLabel: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  nutritionDisclaimer: {
    fontSize: fontSize.xs,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  nutritionPlaceholder: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  nutritionPlaceholderText: {
    flex: 1,
    fontSize: fontSize.sm,
  },
  estimateSuggestionBox: {
    gap: spacing.xs,
  },
  estimateSuggestionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  siteSuggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  siteSuggestionToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  useEstimateButton: {
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  restoreButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
    borderWidth: 2,
    borderRadius: radius.md,
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  restoreButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
});

export default function EditRecipeScreen() {
  return <PublishingConfirmationProvider><EditRecipeScreenContent /></PublishingConfirmationProvider>;
}
