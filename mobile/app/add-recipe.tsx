import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { TextInput } from '@/components/Themed';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { useRecipeQueryClient as useQueryClient, useRecipeMutation as useMutation } from '@/hooks/useRecipeQuery';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { askForAccess } from '@/lib/photoAccess';
import { privateRecipeDrafts, preserveDraftImage } from '@/lib/privateRecipeDrafts';
import { useImportInbox } from '@/hooks/useImportInbox';
import { useImportPreferences } from '@/hooks/useImportPreferences';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { NutritionPanel } from '@/components/NutritionPanel';
import { hasNutritionValues, normalizeNutritionValues } from '@/lib/nutritionPresentation';
import type { NutritionEstimateValues } from '@/lib/api';
/**
 * Add Recipe Screen
 * 
 * Allows users to manually create a recipe with optional image upload.
 */

import type { QuantityEstimate, Nutrition } from '@/types/recipe';
import { useState, useEffect, useRef, useContext } from 'react';
import {
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  View as RNView,
  ActivityIndicator,
  useWindowDimensions,
  type TextInput as NativeTextInput,
} from 'react-native';
import { useRouter, Stack, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import Ionicons from '@/components/Icon';


import { View, Text, TextScaleContext, useColors } from '@/components/Themed';
import { UnitPicker } from '@/components/UnitPicker';
import {
  RecipeVisibilitySelector,
} from '@/components/RecipeVisibilitySelector';
import { api } from '@/lib/api';
import { formatPublishDisclosure } from '@/lib/recipePublishing';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { invalidateCreatedRecipeQueries } from '@/hooks/useRecipes';
import { layout, spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { EquipmentField } from '@/components/EquipmentField';
import { equipmentFromText, equipmentText } from '@/lib/recipeEquipment';
import { useTimerPillRoom } from '@/lib/bottomOverlay';

interface IngredientInput {
  id: string;
  name: string;
  quantity: string;
  unit: string;
  notes: string;
  quantityEstimate?: QuantityEstimate | null;
}

interface StepInput {
  id: string;
  text: string;
}

function nutritionFingerprintFor(ingredients: Array<{ name: string; quantity: string; unit: string; notes: string }>, servings: string) {
  return JSON.stringify({ ingredients: ingredients.map(({ name, quantity, unit, notes }) => ({ name: name.trim(), quantity: quantity.trim(), unit: unit.trim(), notes: notes.trim() })), servings });
}

function AddRecipeScreenContent() {
  const generation = useRecipeOwnerGeneration();
  const { ownerId } = useImportInbox();
  const params = useLocalSearchParams<{ captureOwnerId?: string; initialData?: string; initialImageUri?: string }>();
  const origin = useRef(params.captureOwnerId ?? ownerId);
  if (!origin.current && ownerId) origin.current = ownerId;
  const activeOwner = JSON.parse(generation)[1];
  if ((params.initialData || params.initialImageUri) && (!activeOwner || origin.current !== activeOwner)) {
    return <Text>Reopen this capture from the account that owns it.</Text>;
  }
  return <ManualRecipeForm key={generation} />;
}
function ManualRecipeForm() {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // At large text, fields that share a row stack.
  const { fontScale, width } = useWindowDimensions();
  const large = fontScale * useContext(TextScaleContext) >= 1.3;
  const pillRoom = useTimerPillRoom();
  const queryClient = useQueryClient();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();
  
  // Get initial data from route params for imported-recipe pre-fill.
  const {
    initialData,
    initialImageUri,
    isPublic: isPublicParam,
    fromOcr,
    captureSource,
    captureOwnerId,
  } = useLocalSearchParams<{
    initialData?: string;
    initialImageUri?: string;
    isPublic?: string;
    fromOcr?: string;
    captureSource?: 'photo' | 'text';
    captureOwnerId?: string;
  }>();
  
  const inbox = useImportInbox();
  const captureOwner = useRef({ ownerId: inbox.ownerId, mounted: true });
  captureOwner.current.ownerId = inbox.ownerId;
  useEffect(() => {
    captureOwner.current.mounted = true;
    return () => { captureOwner.current.mounted = false; };
  }, []);
  const savingOwner = useRef<string | null>(null);
  /** From the tap on Save until it fails or the page leaves: a second tap would make the recipe twice. */
  const submitting = useRef(false);
  // `fromOcr` preserves navigation compatibility with released photo flows.
  const importedSource = captureSource === 'text'
    ? 'text'
    : (captureSource === 'photo' || fromOcr === 'true' ? 'photo' : 'manual');
  const importedOwner = useRef<string | null>(captureOwnerId ?? null);
  if (importedSource !== 'manual' && !importedOwner.current && inbox.ownerId) importedOwner.current = inbox.ownerId;

  // Form state
  const [title, setTitle] = useState('');
  const [servings, setServings] = useState('');
  const [estimateContextChanged, setEstimateContextChanged] = useState(false);
  const [prepTime, setPrepTime] = useState('');
  const [cookTime, setCookTime] = useState('');
  const [totalTime, setTotalTime] = useState('');
  const [notes, setNotes] = useState('');
  const [equipment, setEquipment] = useState('');
  const [tags, setTags] = useState('');
  // Opened without a visibility (Discover's empty-library prompt): start Private, then take this owner's account
  // default once it's known. Anything the person chose (or a resumed draft) is final.
  const needsAccountDefault = isPublicParam === undefined && !initialImageUri;
  const [isPublic, setIsPublic] = useState(needsAccountDefault ? false : isPublicParam === 'true');
  const [visibilityTouched, setVisibilityTouched] = useState(false);
  const [defaultAppliedFor, setDefaultAppliedFor] = useState<string | null>(null);
  const accountDefault = useImportPreferences(inbox.ownerId);
  useEffect(() => {
    if (!needsAccountDefault || visibilityTouched || !inbox.ownerId || !accountDefault.ready || defaultAppliedFor === inbox.ownerId) return;
    setDefaultAppliedFor(inbox.ownerId);
    setIsPublic(accountDefault.isPublic);
  }, [needsAccountDefault, visibilityTouched, inbox.ownerId, accountDefault.ready, accountDefault.isPublic, defaultAppliedFor]);
  const defaultPending = needsAccountDefault && !visibilityTouched && (!inbox.ownerId || defaultAppliedFor !== inbox.ownerId);
  const chooseVisibility = (value: 'public' | 'private') => { setVisibilityTouched(true); setIsPublic(value === 'public'); };
  const recoveredImageUri = initialImageUri?.trim() || null;
  const [imageUri, setImageUri] = useState<string | null>(recoveredImageUri);
  
  // Dynamic lists
  const [ingredients, setIngredients] = useState<IngredientInput[]>([
    { id: '1', name: '', quantity: '', unit: '', notes: '' },
  ]);
  const [steps, setSteps] = useState<StepInput[]>([
    { id: '1', text: '' },
  ]);
  
  // Pre-fill form from OCR data if provided
  useEffect(() => {
    if (initialData) {
      try {
        const data = JSON.parse(initialData);
        setEstimateContextChanged(false);
        
        // Basic fields
        if (data.title) setTitle(data.title);
        if (data.servings) setServings(String(data.servings));
        if (data.times?.prep) setPrepTime(data.times.prep);
        if (data.times?.cook) setCookTime(data.times.cook);
        if (data.times?.total) setTotalTime(data.times.total);
        if (data.notes) setNotes(data.notes);
        if (data.equipment?.length) setEquipment(equipmentText(data.equipment));
        if (data.tags?.length) setTags(data.tags.join(', '));
        if (data.nutrition) {
          setSourceNutrition(data.nutrition);
          setEstimatedNutrition(Object.fromEntries(Object.entries(data.nutrition.perServing || {}).filter(([, value]) => typeof value === 'number')));
          setEstimatedNutritionTotal(Object.fromEntries(Object.entries(data.nutrition.total || {}).filter(([, value]) => typeof value === 'number')));
          setNutritionBasis(data.nutrition.servingBasis || 'recipe_servings');
          setNutritionAssumptions(data.nutrition.assumptions || []);
        }
        
        // Preserve the visibility choice made on the OCR review screen.
        if (isPublicParam !== undefined) setIsPublic(isPublicParam !== 'false');
        
        // Ingredients - flatten from components
        const allIngredients: IngredientInput[] = [];
        if (data.components) {
          data.components.forEach((comp: any) => {
            comp.ingredients?.forEach((ing: any, idx: number) => {
              allIngredients.push({
                id: `${allIngredients.length + 1}`,
                name: ing.name || '',
                quantity: ing.quantity || '',
                unit: ing.unit || '',
                notes: ing.notes || '',
              quantityEstimate: ing.quantityEstimate,
              });
            });
          });
        } else if (data.ingredients) {
          data.ingredients.forEach((ing: any, idx: number) => {
            allIngredients.push({
              id: `${idx + 1}`,
              name: ing.name || '',
              quantity: ing.quantity || '',
              unit: ing.unit || '',
              notes: ing.notes || '',
              quantityEstimate: ing.quantityEstimate,
            });
          });
        }
        if (allIngredients.length > 0) {
          setIngredients(allIngredients);
          if (data.nutrition) setNutritionFingerprint(nutritionFingerprintFor(allIngredients, data.servings ? String(data.servings) : ''));
        }
        
        // Steps - flatten from components
        const allSteps: StepInput[] = [];
        if (data.components) {
          data.components.forEach((comp: any) => {
            comp.steps?.forEach((step: string) => {
              allSteps.push({
                id: `${allSteps.length + 1}`,
                text: step,
              });
            });
          });
        } else if (data.steps) {
          data.steps.forEach((step: string, idx: number) => {
            allSteps.push({
              id: `${idx + 1}`,
              text: step,
            });
          });
        }
        if (allSteps.length > 0) {
          setSteps(allSteps);
        }
        
        console.log('Pre-filled form from OCR data');
      } catch {
        // Non-critical: form will be empty, user can fill manually
      }
    }
  }, [initialData, isPublicParam]);
  
  // AI feature states
  const [isGeneratingTags, setIsGeneratingTags] = useState(false);
  const [isEstimatingNutrition, setIsEstimatingNutrition] = useState(false);
  const [sourceNutrition, setSourceNutrition] = useState<(Nutrition & { sourcePerServing?: NutritionEstimateValues }) | null>(null);
  const [estimatedNutrition, setEstimatedNutrition] = useState<NutritionEstimateValues | null>(null);
  const [estimatedNutritionTotal, setEstimatedNutritionTotal] = useState<NutritionEstimateValues | null>(null);
  const [nutritionBasis, setNutritionBasis] = useState<'source' | 'recipe_servings' | 'whole_recipe'>('recipe_servings');
  const [nutritionAssumptions, setNutritionAssumptions] = useState<string[]>([]);
  const [nutritionFingerprint, setNutritionFingerprint] = useState<string | null>(null);
  const currentNutritionFingerprint = nutritionFingerprintFor(ingredients, servings);
  const latestNutritionFingerprint = useRef(currentNutritionFingerprint);
  latestNutritionFingerprint.current = currentNutritionFingerprint;
  const nutritionMatchesInputs = nutritionFingerprint === currentNutritionFingerprint;

  const draft = usePrivateRecipeDraft(inbox.ownerId, 'manual', {
    title, servings, prepTime, cookTime, totalTime, notes, equipment, tags, isPublic, imageUri, ingredients, steps,
    sourceNutrition, estimatedNutrition, estimatedNutritionTotal, nutritionBasis, nutritionAssumptions, nutritionFingerprint,
  }, !!([title, servings, prepTime, cookTime, totalTime, notes, equipment, tags].some(text => text.trim()) || imageUri || ingredients.some(i => [i.name, i.quantity, i.unit, i.notes].some(text => text.trim())) || steps.some(s => s.text.trim())), saved => {
    setTitle(saved.title); setServings(saved.servings); setPrepTime(saved.prepTime); setCookTime(saved.cookTime);
    setTotalTime(saved.totalTime); setNotes(saved.notes); setEquipment(saved.equipment ?? ''); setTags(saved.tags); setVisibilityTouched(true); setIsPublic(saved.isPublic);
    setImageUri(saved.imageUri); setIngredients(saved.ingredients); setSteps(saved.steps);
    setSourceNutrition(saved.sourceNutrition); setEstimatedNutrition(saved.estimatedNutrition); setEstimatedNutritionTotal(saved.estimatedNutritionTotal);
    setNutritionBasis(saved.nutritionBasis); setNutritionAssumptions(saved.nutritionAssumptions); setNutritionFingerprint(saved.nutritionFingerprint);
  }, saved => saved.title);

  // Create recipe mutation
  const createMutation = useMutation({
    mutationFn: async ({ requestedPublic, originalOwner }: { requestedPublic: boolean; originalOwner: string | null }) => {
      const guardOwner = () => {
        if (!originalOwner || !captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) throw new CaptureAccountChangedError();
      };
      guardOwner();
      savingOwner.current = originalOwner;
      // Filter out empty ingredients and steps
      const validIngredients = ingredients
        .filter(ing => ing.name.trim())
        .map(ing => ({
          name: ing.name.trim(),
          quantity: ing.quantity.trim() || null,
          unit: ing.unit.trim() || null,
          notes: ing.notes.trim() || null,
          quantityEstimate: estimateContextChanged || ing.quantity.trim() ? null : ing.quantityEstimate,
        }));

      const validSteps = steps
        .filter(step => step.text.trim())
        .map(step => step.text.trim());

      const isRecoveredImageDraft = importedSource === 'photo'
        && Boolean(recoveredImageUri)
        && Boolean(imageUri);
      if (validIngredients.length === 0 && !isRecoveredImageDraft) {
        throw new Error('Please add at least one ingredient');
      }
      if (validSteps.length === 0 && !isRecoveredImageDraft) {
        throw new Error('Please add at least one step');
      }
      const isStructurallyComplete = validIngredients.length > 0 && validSteps.length > 0;

      const tagList = tags
        .split(',')
        .map(t => t.trim())
        .filter(t => t);

      return api.createManualRecipe(
        {
          title: title.trim(),
          servings: servings ? parseInt(servings, 10) : null,
          prep_time: prepTime.trim() || null,
          cook_time: cookTime.trim() || null,
          total_time: totalTime.trim() || null,
          ingredients: validIngredients,
          steps: validSteps,
          equipment: equipmentFromText(equipment),
          notes: notes.trim() || null,
          tags: tagList.length > 0 ? tagList : null,
          // A source-only recovery remains private until the user completes it.
          is_public: isStructurallyComplete ? requestedPublic : false,
          nutrition: nutritionMatchesInputs ? estimatedNutrition : null,
          nutrition_total: nutritionMatchesInputs ? estimatedNutritionTotal : null,
          nutrition_source_serving_size: nutritionMatchesInputs ? sourceNutrition?.sourceServingSize ?? null : null,
          nutrition_source_per_serving: nutritionMatchesInputs ? sourceNutrition?.sourcePerServing ?? null : null,
          nutrition_serving_basis: nutritionBasis,
          nutrition_assumptions: nutritionAssumptions,
          source_type: importedSource,
        },
        imageUri, guardOwner
      );
    },
    onSuccess: async (recipe) => {
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== savingOwner.current) return;
      invalidateCreatedRecipeQueries(queryClient, recipe.id);
      
      await draft.finish().catch(() => Alert.alert('Recipe saved', 'The on-device draft could not be removed. Discard it before starting another recipe.'));
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== savingOwner.current) return;
      router.replace(`/recipe/${recipe.id}`);
    },
    onError: (error: Error) => {
      submitting.current = false;
      if (error instanceof CaptureAccountChangedError) return;
      Alert.alert('Couldn’t save your recipe', error.message || 'Please try again.');
    },
  });

  const imageLease = () => {
    const owner = inbox.ownerId;
    if (!owner) throw new CaptureAccountChangedError();
    const lease = privateRecipeDrafts.lease(owner);
    const guard = () => {
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== owner) throw new CaptureAccountChangedError();
      privateRecipeDrafts.assert(lease);
    };
    return { lease, guard };
  };
  const handlePickImage = async () => {
    const { lease, guard } = imageLease();
    try {
    // Request permissions
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      askForAccess('photos');
      return;
    }

    guard();
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.8,
    });

    if (!result.canceled && result.assets[0]) {
      guard();
      const uri = await preserveDraftImage(lease, result.assets[0].uri, guard);
      guard(); setImageUri(uri);
    }
    } catch (error) { if (!(error instanceof CaptureAccountChangedError)) Alert.alert('Photo unavailable', 'Please choose the photo again.'); }
  };

  const handleTakePhoto = async () => {
    const { lease, guard } = imageLease();
    try {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      askForAccess('camera');
      return;
    }

    guard();
    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.8,
    });

    if (!result.canceled && result.assets[0]) {
      guard();
      const uri = await preserveDraftImage(lease, result.assets[0].uri, guard);
      guard(); setImageUri(uri);
    }
    } catch (error) { if (!(error instanceof CaptureAccountChangedError)) Alert.alert('Photo unavailable', 'Please take the photo again.'); }
  };

  const showImageOptions = () => {
    Alert.alert('Add Photo', 'Choose an option', [
      { text: 'Take Photo', onPress: handleTakePhoto },
      { text: 'Choose from Library', onPress: handlePickImage },
      ...(imageUri ? [{ text: 'Remove Photo', onPress: () => setImageUri(null), style: 'destructive' as const }] : []),
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  // Every field by name, so Return can go to the next one and Save can go to the one that's missing.
  const fields = useRef(new Map<string, NativeTextInput>());
  const field = (key: string) => (input: NativeTextInput | null) => { if (input) fields.current.set(key, input); else fields.current.delete(key); };
  const goTo = (key: string) => fields.current.get(key)?.focus();
  /** The card or step just added opens with the cursor in it. */
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [unitFor, setUnitFor] = useState<string | null>(null);

  const addIngredient = () => {
    const id = Date.now().toString();
    setEstimateContextChanged(true);
    setJustAdded(id);
    setIngredients([...ingredients, { id, name: '', quantity: '', unit: '', notes: '' }]);
  };
  /** From an ingredient's unit: on to the next ingredient, or a new one after the last. */
  const nextIngredient = (index: number) => {
    const next = ingredients[index + 1];
    if (next) goTo(`name:${next.id}`);
    else if (ingredients[index].name.trim()) addIngredient();
    else fields.current.get(`unit:${ingredients[index].id}`)?.blur();
  };

  const removeIngredient = (id: string) => {
    setEstimateContextChanged(true);
    if (ingredients.length > 1) {
      setIngredients(ingredients.filter(ing => ing.id !== id));
    }
  };

  const updateIngredient = (id: string, field: keyof IngredientInput, value: string) => {
    if (field !== 'notes') setEstimateContextChanged(true);
    setIngredients(ingredients.map(ing =>
      ing.id === id ? { ...ing, [field]: value } : ing
    ));
  };

  const addStep = () => {
    setEstimateContextChanged(true);
    const id = Date.now().toString();
    setJustAdded(id);
    setSteps([...steps, { id, text: '' }]);
  };

  const removeStep = (id: string) => {
    setEstimateContextChanged(true);
    if (steps.length > 1) {
      setSteps(steps.filter(step => step.id !== id));
    }
  };

  const updateStep = (id: string, text: string) => {
    setEstimateContextChanged(true);
    setSteps(steps.map(step =>
      step.id === id ? { ...step, text } : step
    ));
  };

  const saving = createMutation.isPending || isCheckingDisclosure;
  const publishPreview = () => formatPublishDisclosure({ hasPhoto: Boolean(imageUri), hasSourceLink: false, contributorName: null });

  const isRecoveredIncompleteDraft = importedSource === 'photo'
    && Boolean(recoveredImageUri)
    && Boolean(imageUri)
    && (!ingredients.some(ingredient => ingredient.name.trim())
      || !steps.some(step => step.text.trim()));

  const submitRecipe = async () => {
    const originalOwner = importedSource === 'manual' ? inbox.ownerId : importedOwner.current;
    let requestedPublic = isPublic;
    if (requestedPublic && !isRecoveredIncompleteDraft && !(await requestPublishing(publishPreview(), { agreementOnly: true }))) {
      if (!didChoosePrivate()) { submitting.current = false; return; }
      requestedPublic = false;
      setIsPublic(false);
    }
    if (!originalOwner || !captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) { submitting.current = false; return; }
    createMutation.mutate({ requestedPublic, originalOwner });
  };

  const handleSubmit = () => {
    if (defaultPending || submitting.current) return;
    if (!draft.ready) { Alert.alert('One moment', 'Your drafts are still loading. Try again.'); return; }
    // Checked before the publishing question, and OK leads to the field.
    const missing = !title.trim() ? { what: 'Add a title', why: 'Your recipe needs one before it’s saved.', key: 'title' }
      : isRecoveredIncompleteDraft ? null
      : !ingredients.some(item => item.name.trim()) ? { what: 'Add an ingredient', why: 'Your recipe needs at least one before it’s saved.', key: `name:${ingredients[0].id}` }
      : !steps.some(step => step.text.trim()) ? { what: 'Add a step', why: 'Your recipe needs at least one before it’s saved.', key: `step:${steps[0].id}` }
      : null;
    if (missing) { Alert.alert(missing.what, missing.why, [{ text: 'OK', onPress: () => goTo(missing.key) }]); return; }
    submitting.current = true;
    void submitRecipe();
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
      
      // Set the suggested tags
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

    setIsEstimatingNutrition(true);
    try {
      const ingredientStrings = validIngredients.map(i => {
        const qty = i.quantity ? `${i.quantity} ` : '';
        const unit = i.unit ? `${i.unit} ` : '';
        return `${qty}${unit}${i.name}`.trim();
      });
      
      const servingsNum = servings ? Number(servings) : null;
      
      const response = await api.estimateNutrition(ingredientStrings, servingsNum);
      
      if (latestNutritionFingerprint.current !== currentNutritionFingerprint) {
        Alert.alert('Recipe Changed', 'The ingredients or servings changed while estimating. Please estimate again.');
        return;
      }
      setNutritionFingerprint(currentNutritionFingerprint);
      setSourceNutrition(null);
      setEstimatedNutrition(response.nutrition);
      setEstimatedNutritionTotal(response.total ?? null);
      setNutritionBasis(response.servingBasis ?? (servingsNum ? 'recipe_servings' : 'whole_recipe'));
      setNutritionAssumptions(response.assumptions ?? []);
    } catch (error) {
      Alert.alert('Couldn’t estimate nutrition', 'Please try again in a moment.');
    } finally {
      setIsEstimatingNutrition(false);
    }
  };

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: initialData ? 'Edit Recipe' : 'Write your own',
          headerLeft: () => <TouchableOpacity onPress={() => router.back()}
            accessibilityRole="button" accessibilityLabel={initialData ? 'Cancel editing recipe' : 'Cancel adding recipe'}
            style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 10 }}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: colors.actionText }}>Cancel</Text>
          </TouchableOpacity>,

        }}
      />
      
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? undefined : 'height'}
      >
        <View style={styles.container}>
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + spacing.xl + pillRoom }]}
            keyboardShouldPersistTaps="handled"
            // iOS keeps the field being typed in above the keyboard.
            automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          >
            <RecipeDraftNotice form draft={draft} />
            {/* Image Section */}
            <TouchableOpacity
              style={[styles.imageSection, { backgroundColor: colors.backgroundSecondary }]}
              onPress={showImageOptions}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={imageUri ? 'Change recipe photo' : 'Add recipe photo'}
            >
              {imageUri ? (
                <Image source={{ uri: imageUri }} style={styles.recipeImage} />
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
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="Recipe name"
                placeholderTextColor={colors.textMuted}
                value={title}
                onChangeText={setTitle}
                ref={field('title')}
                accessibilityLabel="Title"
              />
            </RNView>

            {/* Meta Row */}
            <RNView style={[styles.metaRow, large && styles.stacked]}>
              <RNView style={!large && styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Servings</Text>
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                  placeholder="4"
                  placeholderTextColor={colors.textMuted}
                  value={servings}
                  onChangeText={value => { setEstimateContextChanged(true); setServings(value); }}
                  keyboardType="number-pad"
                />
              </RNView>
              <RNView style={!large && styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Prep Time</Text>
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                  placeholder="15 min"
                  placeholderTextColor={colors.textMuted}
                  value={prepTime}
                  onChangeText={setPrepTime}
                />
              </RNView>
            </RNView>

            <RNView style={[styles.metaRow, large && styles.stacked]}>
              <RNView style={!large && styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Cook Time</Text>
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                  placeholder="30 min"
                  placeholderTextColor={colors.textMuted}
                  value={cookTime}
                  onChangeText={setCookTime}
                />
              </RNView>
              <RNView style={!large && styles.metaItem}>
                <Text style={[styles.label, { color: colors.text }]}>Total Time</Text>
                <TextInput
                  style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                  placeholder="45 min"
                  placeholderTextColor={colors.textMuted}
                  value={totalTime}
                  onChangeText={setTotalTime}
                />
              </RNView>
            </RNView>

            {/* Ingredients */}
            <RNView style={styles.section}>
              <Text fitWidth={width - 2 * layout.margin} style={[styles.sectionTitle, { color: colors.text, marginBottom: spacing.sm }]}>{'Ingredients\u00a0*'}</Text>
              
              {ingredients.map((ing, index) => (
                <RNView 
                  key={ing.id} 
                  style={[styles.ingredientCard, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
                >
                  {/* Header row with number and delete */}
                  <RNView style={styles.ingredientHeader}>
                    <RNView style={[styles.ingredientBadge, { backgroundColor: colors.tint + '20' }]}>
                      <Text style={[styles.ingredientBadgeText, { color: colors.actionText }]}>{index + 1}</Text>
                    </RNView>
                    {ingredients.length > 1 && (
                      <TouchableOpacity
                        onPress={() => removeIngredient(ing.id)}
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
                    placeholder="Ingredient name"
                    placeholderTextColor={colors.textMuted}
                    value={ing.name}
                    onChangeText={(v) => updateIngredient(ing.id, 'name', v)}
                    ref={field(`name:${ing.id}`)}
                    autoFocus={ing.id === justAdded}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => goTo(`amount:${ing.id}`)}
                    accessibilityLabel={`Ingredient ${index + 1} name`}
                  />
                  
                  {/* Qty + Unit row */}
                  <RNView style={[styles.qtyUnitRow, large && styles.stacked]}>
                    <TextInput
                      style={[styles.input, !large && styles.qtyInput, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                      placeholder="Amount"
                      placeholderTextColor={colors.textMuted}
                      value={ing.quantity}
                      onChangeText={(v) => updateIngredient(ing.id, 'quantity', v)}
                      ref={field(`amount:${ing.id}`)}
                      // Digits first, with the slash for 1/2 on the same keyboard.
                      keyboardType="numbers-and-punctuation"
                      returnKeyType="next"
                      submitBehavior="submit"
                      onSubmitEditing={() => goTo(`unit:${ing.id}`)}
                      accessibilityLabel={`Ingredient ${index + 1} amount`}
                    />
                    <RNView style={[styles.unitPickerContainer, !large && styles.unitPickerBeside, { backgroundColor: colors.background, borderColor: colors.border }]}>
                      <TextInput
                        style={[styles.unitInput, { color: colors.text }]}
                        value={ing.unit}
                        onChangeText={(v) => updateIngredient(ing.id, 'unit', v)}
                        ref={field(`unit:${ing.id}`)}
                        autoCapitalize="none"
                        returnKeyType="next"
                        submitBehavior="submit"
                        onSubmitEditing={() => nextIngredient(index)}
                        accessibilityLabel={`Ingredient ${index + 1} unit`}
                        placeholder="Unit"
                        placeholderTextColor={colors.textMuted}
                      />
                      <TouchableOpacity
                        style={styles.unitDropdownButton}
                        accessibilityRole="button"
                        accessibilityLabel={`Choose unit for ingredient ${index + 1}`}
                        onPress={() => { Keyboard.dismiss(); setUnitFor(ing.id); }}
                      >
                        <Ionicons name="chevron-down" size={16} color={colors.textMuted} />
                      </TouchableOpacity>
                    </RNView>
                  </RNView>
                  
                  {/* Notes */}
                  <TextInput
                    style={[styles.input, { backgroundColor: colors.background, color: colors.text, borderColor: colors.border }]}
                    placeholder="Notes (e.g., diced, room temp)"
                    placeholderTextColor={colors.textMuted}
                    value={ing.notes}
                    onChangeText={(v) => updateIngredient(ing.id, 'notes', v)}
                  />
                </RNView>
              ))}
              
              {/* Add button at bottom */}
              <TouchableOpacity 
                onPress={addIngredient} 
                style={[styles.addButtonBottom, { borderColor: colors.tint }]}
                accessibilityRole="button"
              >
                <Ionicons name="add-circle-outline" size={20} color={colors.actionText} />
                <Text style={[styles.addButtonText, { color: colors.actionText }]}>Add Ingredient</Text>
              </TouchableOpacity>
            </RNView>

            {/* Steps */}
            <RNView style={styles.section}>
              <Text fitWidth={width - 2 * layout.margin} style={[styles.sectionTitle, { color: colors.text, marginBottom: spacing.sm }]}>{'Instructions\u00a0*'}</Text>
              
              {steps.map((step, index) => (
                <RNView key={step.id} style={styles.stepRow}>
                  <RNView style={[styles.stepNumber, { backgroundColor: colors.tint }]}>
                    <Text style={[styles.stepNumberText, { color: colors.onTint }]}>{index + 1}</Text>
                  </RNView>
                  <TextInput
                    style={[styles.input, styles.stepInput, { color: colors.text, borderColor: colors.border }]}
                    placeholder="Describe this step..."
                    placeholderTextColor={colors.textMuted}
                    value={step.text}
                    onChangeText={(v) => updateStep(step.id, v)}
                    ref={field(`step:${step.id}`)}
                    autoFocus={step.id === justAdded}
                    accessibilityLabel={`Step ${index + 1}`}
                    multiline
                  />
                  <TouchableOpacity
                    onPress={() => removeStep(step.id)}
                    style={styles.removeButton}
                    disabled={steps.length === 1}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove step ${index + 1}`}
                    accessibilityState={{ disabled: steps.length === 1 }}
                  >
                    <Ionicons
                      name="close-circle"
                      size={24}
                      color={steps.length === 1 ? colors.border : colors.error}
                    />
                  </TouchableOpacity>
                </RNView>
              ))}
              
              {/* Add button at bottom */}
              <TouchableOpacity 
                onPress={addStep} 
                style={[styles.addButtonBottom, { borderColor: colors.tint }]}
                accessibilityRole="button"
              >
                <Ionicons name="add-circle-outline" size={20} color={colors.actionText} />
                <Text style={[styles.addButtonText, { color: colors.actionText }]}>Add Step</Text>
              </TouchableOpacity>
            </RNView>

            {/* Tags */}
            <RNView style={styles.section}>
              <RNView style={styles.labelRow}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Tags</Text>
                <AiPill label="Suggest" busy={isGeneratingTags} onPress={handleSuggestTags}
                  disabled={isGeneratingTags || ingredients.filter(i => i.name.trim()).length === 0} />
              </RNView>
              <TextInput
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
                placeholder="dinner, quick, italian (comma separated)"
                placeholderTextColor={colors.textMuted}
                value={tags}
                onChangeText={setTags}
              />
            </RNView>

            <EquipmentField value={equipment} onChangeText={setEquipment} styles={{ section: styles.section, label: [styles.sectionTitle, styles.sectionTitleAlone],
              input: [styles.input, styles.textArea, { color: colors.text, borderColor: colors.border }] }} />

            {/* Notes */}
            <RNView style={styles.section}>
              <Text style={[styles.sectionTitle, styles.sectionTitleAlone, { color: colors.text }]}>Notes</Text>
              <TextInput
                style={[styles.input, styles.textArea, { color: colors.text, borderColor: colors.border }]}
                placeholder="Any additional notes or tips..."
                placeholderTextColor={colors.textMuted}
                value={notes}
                onChangeText={setNotes}
                multiline
              />
            </RNView>

            {/* Nutrition Estimate */}
            <RNView style={styles.section}>
              <RNView style={styles.labelRow}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Nutrition</Text>
                <AiPill label="Estimate" busy={isEstimatingNutrition} onPress={handleEstimateNutrition}
                  disabled={isEstimatingNutrition || ingredients.filter(i => i.name.trim()).length === 0} />
              </RNView>
              
              {nutritionMatchesInputs && (estimatedNutrition || estimatedNutritionTotal) ? (
                <NutritionPanel nutrition={{
                  ...sourceNutrition,
                  perServing: normalizeNutritionValues(estimatedNutrition),
                  total: normalizeNutritionValues(estimatedNutritionTotal),
                  servingBasis: nutritionBasis, assumptions: nutritionAssumptions,
                }} metadata={{ status: 'current' }} isLoading={isEstimatingNutrition} />
              ) : <Text style={[styles.nutritionPlaceholderText, { color: colors.textMuted }]}>Estimate nutrition from your ingredients. Without a serving count, estimates cover the whole recipe.</Text>}
            </RNView>

            {isRecoveredIncompleteDraft && (
              <Text style={[styles.nutritionDisclaimer, { color: colors.textMuted }]}>
                This image can be saved privately as a draft. Add at least one ingredient and
                instruction before publishing.
              </Text>
            )}

            {/* Part of the form, not a bar over it: pinned, it left no room to see what's being typed. */}
            <RecipeVisibilitySelector compact value={isPublic ? 'public' : 'private'}
              onChange={chooseVisibility}
              disabled={createMutation.isPending || isCheckingDisclosure || isRecoveredIncompleteDraft || defaultPending} />
            <TouchableOpacity
              onPress={handleSubmit}
              disabled={saving || defaultPending}
              style={[styles.saveButton, { backgroundColor: colors.tint }]}
              accessibilityRole="button"
              accessibilityLabel={saving ? 'Saving recipe' : undefined}
              accessibilityState={{ disabled: saving || defaultPending, busy: saving }}
            >
              <Text style={[styles.saveButtonText, { color: colors.onTint }, saving && styles.aiButtonHidden]}>
                {isRecoveredIncompleteDraft ? 'Save draft' : (isPublic ? 'Publish' : 'Save private')}
              </Text>
              {saving && <ActivityIndicator style={styles.aiButtonSpinner} size="small" color={colors.onTint} />}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <UnitPicker visible={unitFor !== null} value={ingredients.find(item => item.id === unitFor)?.unit ?? ''} onClose={() => setUnitFor(null)}
        onChoose={unit => { if (unitFor) updateIngredient(unitFor, 'unit', unit); }} />
    </>
  );
}

/** A small AI action. The label stays laid out under the spinner, so the pill keeps its size while it works (UI-07). */
function AiPill({ label, busy, disabled, onPress }: { label: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled, busy }} style={[styles.aiButton, { backgroundColor: colors.tint }]}>
      <RNView style={[styles.aiButtonContent, busy && styles.aiButtonHidden]}>
        <Ionicons name="sparkles" size={14} color={colors.onTint} />
        <Text style={[styles.aiButtonText, { color: colors.onTint }]}>{label}</Text>
      </RNView>
      {busy && <ActivityIndicator style={styles.aiButtonSpinner} size="small" color={colors.onTint} />}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: layout.margin,
  },
  // The label stays laid out under the spinner, so the bar keeps its size while saving at any text size (UI-07).
  saveButton: {
    minHeight: 50,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  saveButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  imageSection: {
    height: 200,
    borderRadius: radius.lg,
    overflow: 'hidden',
    marginBottom: spacing.lg,
  },
  recipeImage: {
    width: '100%',
    height: '100%',
  },
  imagePlaceholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  imagePlaceholderText: {
    marginTop: spacing.sm,
    fontSize: fontSize.md,
  },
  section: {
    marginBottom: spacing.lg,
  },
  sectionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  sectionTitleAlone: { marginBottom: spacing.sm },
  label: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  labelRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: fontSize.md,
  },
  textArea: {
    minHeight: 100,
    textAlignVertical: 'top',
  },
  metaRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  metaItem: {
    flex: 1,
  },
  stacked: { flexDirection: 'column' },
  addButtonBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  addButtonText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  ingredientCard: {
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  ingredientHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  ingredientBadge: {
    minWidth: 28,
    minHeight: 28,
    paddingHorizontal: 6,
    borderRadius: radius.full,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ingredientBadgeText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
  },
  removeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyUnitRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  qtyInput: {
    width: 104,
  },
  unitPickerBeside: { flex: 1 },
  unitPickerContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingRight: spacing.xs,
  },
  unitInput: {
    flex: 1,
    // The same inset as the amount beside it.
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    fontSize: fontSize.md,
  },
  unitDropdownButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  stepNumber: {
    minWidth: 28,
    minHeight: 28,
    paddingHorizontal: 6,
    borderRadius: radius.full,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  stepNumberText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  stepInput: {
    flex: 1,
    minHeight: 60,
    textAlignVertical: 'top',
  },
  aiButton: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
  },
  aiButtonContent: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  aiButtonHidden: { opacity: 0 },
  aiButtonSpinner: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  aiButtonText: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  nutritionCard: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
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
});

export default function AddRecipeScreen() {
  return <PublishingConfirmationProvider><AddRecipeScreenContent /></PublishingConfirmationProvider>;
}
