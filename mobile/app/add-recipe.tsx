/**
 * Add Recipe Screen
 *
 * Writes a new recipe, with a photo if there's one. What's typed is kept as a draft on the phone.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TouchableOpacity } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EquipmentField } from '@/components/EquipmentField';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { RecipeVisibilitySelector } from '@/components/RecipeVisibilitySelector';
import { Text, View, useColors } from '@/components/Themed';
import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { layout, spacing } from '@/constants/Colors';
import { useImportInbox } from '@/hooks/useImportInbox';
import { useImportPreferences } from '@/hooks/useImportPreferences';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { useRecipeMutation as useMutation, useRecipeQueryClient as useQueryClient } from '@/hooks/useRecipeQuery';
import { invalidateCreatedRecipeQueries } from '@/hooks/useRecipes';
import { api, type NutritionEstimateValues } from '@/lib/api';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { normalizeNutritionValues } from '@/lib/nutritionPresentation';
import { emptyLists, listsFromDraft, listsFromRecipe, nutritionInputs, type RecipeLists } from '@/lib/recipeEditor';
import { equipmentText } from '@/lib/recipeEquipment';
import { formatPublishDisclosure } from '@/lib/recipePublishing';
import type { Nutrition } from '@/types/recipe';
import { HeaderSave } from '@/components/recipe-editor/HeaderSave';
import { BasicsFields, NotesField, NutritionField, PhotoField, SaveButton, TagsField, TitleField, type Basics } from '../components/recipe-editor/RecipeFields';
import { RecipeListsEditor } from '../components/recipe-editor/RecipeListsEditor';
import { editorStyles } from '../components/recipe-editor/styles';
import { useKeepEdits } from '../hooks/useKeepEdits';
import { useKeepPlace } from '../hooks/useKeepPlace';
import { noNutrition, noWords, nutritionFrom, useRecipeForm } from '../hooks/useRecipeForm';
import { useRecipePhoto } from '../hooks/useRecipePhoto';

type SourceNutrition = Nutrition & { sourcePerServing?: NutritionEstimateValues };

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
/** What the form starts with: nothing, or what was read from a photo or pasted text. */
function start(initialData?: string) {
  let read: any = null;
  try { read = initialData ? JSON.parse(initialData) : null; } catch { /* It opens empty, ready to type. */ }
  if (!read) return { words: noWords, lists: emptyLists(), nutrition: noNutrition, source: null as SourceNutrition | null };
  const lists = listsFromRecipe(read), servings = read.servings ? String(read.servings) : '';
  return {
    lists, source: (read.nutrition ?? null) as SourceNutrition | null, nutrition: nutritionFrom(read.nutrition, lists, servings),
    words: {
      title: read.title || '', servings, prepTime: read.times?.prep || '', cookTime: read.times?.cook || '', totalTime: read.times?.total || '',
      notes: read.notes || '', equipment: equipmentText(read.equipment), tags: (read.tags ?? []).join(', '),
    },
  };
}

/** What an estimated amount was worked out from. */
const contextOf = (lists: Pick<RecipeLists, 'ingredients' | 'steps'>, servings: string) =>
  JSON.stringify([nutritionInputs(lists.ingredients, servings), lists.steps.map(step => step.text.trim()).filter(Boolean)]);

function ManualRecipeForm() {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const queryClient = useQueryClient();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();
  const { initialData, initialImageUri, isPublic: isPublicParam, fromOcr, captureSource, captureOwnerId } = useLocalSearchParams<{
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
  const isStill = (owner: string | null) => !!owner && captureOwner.current.mounted && captureOwner.current.ownerId === owner;
  // `fromOcr` preserves navigation compatibility with released photo flows.
  const importedSource = captureSource === 'text' ? 'text' : (captureSource === 'photo' || fromOcr === 'true' ? 'photo' : 'manual');
  const importedOwner = useRef<string | null>(captureOwnerId ?? null);
  if (importedSource !== 'manual' && !importedOwner.current && inbox.ownerId) importedOwner.current = inbox.ownerId;

  const [started] = useState(() => start(initialData));
  const form = useRecipeForm(() => started);
  const { words, setWord, editor, nutrition } = form;
  const place = useKeepPlace();
  const [sourceNutrition, setSourceNutrition] = useState(started.source);
  const recoveredImageUri = initialImageUri?.trim() || null;
  const [imageUri, setImageUri] = useState<string | null>(recoveredImageUri);

  // Opened without a visibility (Discover's empty-library prompt): start Private, then take this owner's account
  // default once it's known. Anything the person chose (or a resumed draft) is final.
  const needsAccountDefault = isPublicParam === undefined && !initialImageUri;
  const [isPublic, setIsPublic] = useState(!needsAccountDefault && isPublicParam === 'true');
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

  // An amount estimated for the recipe as it was read says nothing about a changed one.
  const context = contextOf(editor, words.servings);
  const [readContext, setReadContext] = useState(context);

  const draft = usePrivateRecipeDraft(inbox.ownerId, 'manual', { ...form.draft, isPublic, imageUri, sourceNutrition, readContext },
    form.hasAnything || !!imageUri, saved => {
      // An older draft may say nothing about equipment; what was typed here before it isn't the draft's.
      form.restore({ ...saved, equipment: saved.equipment ?? '' });
      setReadContext(saved.readContext ?? contextOf(listsFromDraft(saved), saved.servings ?? ''));
      setVisibilityTouched(true); setIsPublic(saved.isPublic); setImageUri(saved.imageUri ?? null); setSourceNutrition(saved.sourceNutrition ?? null);
    }, saved => saved.title);
  // Until this account's drafts can be reached there's nowhere to keep it, so leaving still asks.
  useKeepEdits((form.hasAnything || !!imageUri) && !inbox.ownerId);

  const savingOwner = useRef<string | null>(null);
  /** From the tap on Save until it fails or the page leaves: a second tap would make the recipe twice. */
  const submitting = useRef(false);
  const isRecoveredImageDraft = importedSource === 'photo' && !!recoveredImageUri && !!imageUri;
  const isRecoveredIncompleteDraft = isRecoveredImageDraft && !(form.hasIngredients && form.hasSteps);
  const createMutation = useMutation({
    mutationFn: async ({ requestedPublic, originalOwner }: { requestedPublic: boolean; originalOwner: string | null }) => {
      const guardOwner = () => { if (!isStill(originalOwner)) throw new CaptureAccountChangedError(); };
      guardOwner();
      savingOwner.current = originalOwner;
      const saved = form.toSave(), held = form.isNutritionStale ? null : nutrition, source = held && !nutrition.isNew ? sourceNutrition : null;
      const components = context === readContext ? saved.components
        : saved.components.map(part => ({ ...part, ingredients: part.ingredients.map(item => ({ ...item, quantityEstimate: null })) }));
      return api.createManualRecipe({
        ...saved, components, ingredients: components.flatMap(part => part.ingredients),
        // A source-only recovery remains private until the user completes it.
        is_public: form.hasIngredients && form.hasSteps ? requestedPublic : false,
        nutrition: held?.perServing ?? null, nutrition_total: held?.total ?? null,
        nutrition_source_serving_size: source?.sourceServingSize ?? null, nutrition_source_per_serving: source?.sourcePerServing ?? null,
        nutrition_serving_basis: held?.basis, nutrition_assumptions: held?.assumptions ?? [],
        source_type: importedSource,
      }, imageUri, guardOwner);
    },
    onSuccess: async (recipe) => {
      if (!isStill(savingOwner.current)) return;
      invalidateCreatedRecipeQueries(queryClient, recipe.id);
      await draft.finish().catch(() => {
        Alert.alert('Recipe saved', 'The on-device draft could not be removed. Delete it before starting another recipe.');
        return draft.leave();
      });
      if (isStill(savingOwner.current)) router.replace(`/recipe/${recipe.id}`);
    },
    onError: (error: Error) => {
      submitting.current = false;
      if (error instanceof CaptureAccountChangedError) return;
      Alert.alert('Couldn’t save your recipe', error.message || 'Please try again.');
    },
  });
  const isSaving = createMutation.isPending || isCheckingDisclosure;

  const submit = async () => {
    const originalOwner = importedSource === 'manual' ? inbox.ownerId : importedOwner.current;
    let requestedPublic = isPublic;
    if (requestedPublic && !isRecoveredIncompleteDraft
      && !(await requestPublishing(formatPublishDisclosure({ hasPhoto: !!imageUri, hasSourceLink: false, contributorName: null }), { agreementOnly: true }))) {
      if (!didChoosePrivate()) { submitting.current = false; return; }
      requestedPublic = false;
      setIsPublic(false);
    }
    if (!isStill(originalOwner)) { submitting.current = false; return; }
    createMutation.mutate({ requestedPublic, originalOwner });
  };
  const save = () => {
    if (defaultPending || submitting.current) return;
    if (!draft.ready) { Alert.alert('One moment', 'Your drafts are still loading. Try again.'); return; }
    // Checked before the publishing question, and OK leads to the field.
    if (form.asksForMissing({ needsIngredient: !isRecoveredImageDraft, needsStep: !isRecoveredImageDraft })) return;
    submitting.current = true;
    void submit();
  };
  const choosePhoto = useRecipePhoto({ ownerId: inbox.ownerId, onPick: setImageUri, onRemove: imageUri ? () => setImageUri(null) : undefined });

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: initialData ? 'Edit recipe' : 'Write your own',
          headerLeft: () => <TouchableOpacity onPress={() => router.back()} style={styles.cancel}
            accessibilityRole="button" accessibilityLabel={initialData ? 'Cancel editing recipe' : 'Cancel adding recipe'}>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: colors.actionText }}>Cancel</Text>
          </TouchableOpacity>,
          headerRight: () => <HeaderSave title={isPublic && !isRecoveredIncompleteDraft ? 'Publish' : 'Save'} busy={isSaving} disabled={defaultPending} onPress={save} />,
        }}
      />
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <View style={styles.container} pointerEvents={isCheckingDisclosure ? 'none' : 'auto'}>
          <ScrollView
            ref={place.scroll}
            onScroll={place.onScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl + pillRoom }]}
            keyboardShouldPersistTaps="handled"
            // iOS keeps the field being typed in above the keyboard.
            automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            <RecipeDraftNotice form draft={draft} />
            <PhotoField uri={imageUri} onPress={choosePhoto} />
            <TitleField value={words.title} onChange={value => setWord('title', value)} inputRef={input => editor.actions.register('title', input)} />
            <BasicsFields values={words} onChange={(key: keyof Basics, value) => setWord(key, value)} />
            <RecipeListsEditor editor={editor} place={place} />
            <EquipmentField value={words.equipment} onChangeText={value => setWord('equipment', value)} styles={{ section: editorStyles.section, label: [editorStyles.sectionTitle, editorStyles.sectionTitleAlone],
              input: [editorStyles.input, editorStyles.tall, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }] }} />
            <NotesField value={words.notes} onChange={value => setWord('notes', value)} />
            <TagsField value={words.tags} onChange={value => setWord('tags', value)} busy={form.isSuggesting} disabled={!form.hasIngredients} onSuggest={() => { void form.suggestTags(); }} />
            {/* A new recipe can't be saved with numbers for other amounts, so they go as soon as those change. */}
            <NutritionField busy={form.isEstimating} disabled={!form.hasIngredients} onEstimate={() => { void form.estimateNutrition(); }}
              panel={form.hasNutrition && !form.isNutritionStale ? {
                nutrition: { ...(!nutrition.isNew && sourceNutrition), perServing: normalizeNutritionValues(nutrition.perServing), total: normalizeNutritionValues(nutrition.total),
                  servingBasis: nutrition.basis, assumptions: nutrition.assumptions },
                metadata: { status: 'current' },
              } : null} />
            {isRecoveredIncompleteDraft && <Text style={[editorStyles.sectionHint, { color: colors.textSecondary }]}>
              This image can be saved privately as a draft. Add at least one ingredient and step before publishing.
            </Text>}
            {/* Part of the form, not a bar over it: pinned, it left no room to see what's being typed. */}
            <RecipeVisibilitySelector compact value={isPublic ? 'public' : 'private'} onChange={chooseVisibility} disabled={isSaving || isRecoveredIncompleteDraft || defaultPending} />
            <SaveButton title={isRecoveredIncompleteDraft ? 'Save draft' : isPublic ? 'Publish' : 'Save private'} busy={isSaving} disabled={defaultPending} onPress={save} />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: layout.margin },
  cancel: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 10 },
});

export default function AddRecipeScreen() {
  return <PublishingConfirmationProvider><AddRecipeScreenContent /></PublishingConfirmationProvider>;
}
