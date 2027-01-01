/**
 * Edit Recipe Screen
 *
 * Changes a saved recipe, or a captured one that still needs its details. Extracted recipes keep their original.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TouchableOpacity, View as RNView } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '@clerk/expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EquipmentField } from '@/components/EquipmentField';
import Ionicons from '@/components/Icon';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { RecipeVisibilitySelector } from '@/components/RecipeVisibilitySelector';
import { Text, View, useColors } from '@/components/Themed';
import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { fontSize, fontWeight, layout, radius, spacing } from '@/constants/Colors';
import { useImportInbox } from '@/hooks/useImportInbox';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { useRecipeMutation as useMutation, useRecipeQuery as useQuery, useRecipeQueryClient as useQueryClient } from '@/hooks/useRecipeQuery';
import { invalidateCreatedRecipeQueries, recipeKeys } from '@/hooks/useRecipes';
import { useScaledServings } from '@/hooks/useScaledServings';
import { api, type RecipeImageUpload } from '@/lib/api';
import { getApiErrorMessage } from '@/lib/apiErrorMessage';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { applyCaptureEdits } from '@/lib/captureRecipeEdits';
import type { CapturedRecipeSaveInput } from '@/lib/captureSave';
import { captureSaveFailure } from '@/lib/captureSaveFailure';
import { recoverFailedCaptureSave } from '@/lib/captureSaveRecovery';
import { importInbox } from '@/lib/importInbox';
import { normalizeNutritionValues } from '@/lib/nutritionPresentation';
import { OCR_PUBLISH_DISCLOSURE } from '@/lib/ocrReview';
import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { listsContent, listsFromRecipe } from '@/lib/recipeEditor';
import { equipmentText } from '@/lib/recipeEquipment';
import { getRecipeFieldReviewProgress, isRecipePathVerified, usesRecipeFieldReview } from '@/lib/recipeFieldReview';
import { formatPublishDisclosure, getPublishDisclosure } from '@/lib/recipePublishing';
import { isSharedCopy, SHARED_COPY_PUBLISH_NOTE } from '@/lib/recipeShare';
import { servingsLabel } from '@/lib/servingsNote';
import { showToast } from '@/lib/toast';
import type { Recipe } from '@/types/recipe';
import { BasicsFields, NotesField, NutritionField, PhotoField, SaveButton, TagsField, TitleField, type Basics } from '../../components/recipe-editor/RecipeFields';
import { RecipeListsEditor } from '../../components/recipe-editor/RecipeListsEditor';
import { editorStyles } from '../../components/recipe-editor/styles';
import { useKeepEdits } from '../../hooks/useKeepEdits';
import { useKeepPlace } from '../../hooks/useKeepPlace';
import { nutritionFrom, useRecipeForm, type RecipeWords } from '../../hooks/useRecipeForm';
import { useRecipePhoto } from '../../hooks/useRecipePhoto';

type EditRecipeData = Parameters<typeof api.editRecipe>[1];
interface EditSnapshot {
  captureRequest?: Omit<CapturedRecipeSaveInput, 'requestGuard'>;
  data: EditRecipeData;
  imageUri: string | null;
  publishingPreview: string | null;
}
interface Capture { id: string; ownerId: string; recipe: Recipe; originalPages?: RecipeImageUpload[]; resume?: boolean; guard: () => void }

/** Where each of these is checked in a recipe that was read from somewhere. */
const REVIEWED_AT: Partial<Record<keyof RecipeWords, string>> = { title: 'title', servings: 'servings', prepTime: 'times.prep', cookTime: 'times.cook', totalTime: 'times.total' };

function EditRecipeScreenContent() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useAuth();
  const generation = useRecipeOwnerGeneration();
  return <EditRecipeForm key={`${generation}:${userId ?? 'signed-out'}:${id}`} owner={userId} />;
}

export function EditRecipeForm({ owner, capture }: { owner: string | null | undefined; capture?: Capture }) {
  const router = useRouter();
  const colors = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const guard = () => { if (!alive.current || !owner) throw new Error('Account changed; reopen this recipe.'); capture?.guard(); };
  const { data: loaded, isLoading, isError, refetch } = useQuery({
    queryKey: ['recipe', id, owner],
    queryFn: ({ signal }) => api.getRecipe(id!, signal, guard),
    enabled: !!id && !!owner && !capture,
  });
  // The form holds the recipe it opened with, whatever arrives later.
  const [opened, setOpened] = useState<{ recipe: Recipe; times: number } | null>(null);
  useEffect(() => { if (!opened && loaded) setOpened({ recipe: loaded, times: 0 }); }, [opened, loaded]);
  const recipe = capture?.recipe ?? opened?.recipe ?? loaded;

  if (isLoading && !capture && !recipe) {
    return (
      <View style={styles.message}>
        <ActivityIndicator size="large" color={colors.actionText} />
        <Text style={[styles.loadingText, { color: colors.textMuted }]}>Loading recipe…</Text>
      </View>
    );
  }
  if (!recipe || !owner) {
    return <View style={styles.message}>
      <Text>{owner ? 'Couldn’t load this recipe.' : 'Sign in to edit this recipe.'}</Text>
      {owner && isError && <TouchableOpacity accessibilityRole="button" onPress={() => { void refetch(); }}><Text>Try again</Text></TouchableOpacity>}
      <TouchableOpacity accessibilityRole="button" onPress={() => router.back()}><Text>Go back</Text></TouchableOpacity>
    </View>;
  }
  const newer = !capture && loaded && (recipe.content_revision ?? 1) !== (loaded.content_revision ?? 1) ? loaded : null;
  return <Editor key={opened?.times ?? 0} recipe={recipe} capture={capture} owner={owner} guard={guard}
    newer={newer} onReload={() => { if (newer) setOpened(current => ({ recipe: newer, times: (current?.times ?? 0) + 1 })); }} />;
}

/** What the form starts with. */
function open(recipe: Recipe) {
  const { extracted } = recipe, times = extracted.times || {};
  const lists = listsFromRecipe(extracted, recipe.extraction_evidence), servings = extracted.servings?.toString() || '';
  return {
    lists,
    words: {
      title: extracted.title || '', servings, prepTime: times.prep || '', cookTime: times.cook || '', totalTime: times.total || '',
      notes: extracted.notes || '', equipment: equipmentText(extracted.equipment), tags: (extracted.tags || []).join(', '),
    },
    nutrition: nutritionFrom(extracted.nutrition, lists, servings, extracted.derivedData?.nutrition?.model || null),
  };
}

function Editor({ recipe, capture, owner, guard, newer, onReload }: {
  recipe: Recipe; capture?: Capture; owner: string; guard: () => void;
  /** Saved somewhere else since this was opened. */
  newer: Recipe | null;
  onReload: () => void;
}) {
  const router = useRouter();
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const queryClient = useQueryClient();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();
  const inbox = useImportInbox();
  const alive = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const place = useKeepPlace();

  const form = useRecipeForm(() => open(recipe));
  const { words, setWord, editor, nutrition } = form;
  const reviewing = usesRecipeFieldReview(recipe.extraction_evidence);
  const [reviewedPaths, setReviewedPaths] = useState(() => Object.values(REVIEWED_AT).filter(path => isRecipePathVerified(recipe.extraction_evidence, path)));
  const [isPublic, setIsPublic] = useState(recipe.is_public);
  const [newImageUri, setNewImageUri] = useState<string | null>(null);
  const [isPhotoRemoved, setIsPhotoRemoved] = useState(false);
  const photoUri = newImageUri || (isPhotoRemoved ? null : recipe.thumbnail_url) || null;
  const setPhoto = (uri: string | null, removed = false) => { setNewImageUri(uri); setIsPhotoRemoved(removed); };
  const scaled = useScaledServings(id, recipe.extracted.servings || 1);
  const { data: originalStatus } = useQuery({
    queryKey: ['recipe-original', id, owner],
    queryFn: ({ signal }) => api.checkHasOriginal(id!, signal, guard),
    enabled: !!id && !capture,
  });

  const type = (key: keyof RecipeWords, value: string) => {
    setWord(key, value);
    const path = REVIEWED_AT[key];
    if (path) setReviewedPaths(current => current.includes(path) ? current : [...current, path]);
  };

  // Anything different from what the recipe opened with is the cook's, and is kept. Which fields were touched only
  // counts where a review saves it, so a typo put right is no change.
  const content = JSON.stringify([words, listsContent(editor.lists, reviewing), isPublic, newImageUri, isPhotoRemoved, nutrition.perServing, nutrition.total, nutrition.isNew, reviewing && [...reviewedPaths].sort()]);
  const [openedWith] = useState(content);
  const isChanged = !capture && content !== openedWith;
  const revision = Number(recipe.content_revision ?? 1);
  const draft = usePrivateRecipeDraft(capture?.ownerId ?? inbox.ownerId, capture ? 'recovery' : `edit:${id}`, {
    ...(capture && { originalPages: capture.originalPages, recipe: capture.recipe, captureId: capture.id }),
    ...form.draft, isPublic, imageUri: newImageUri, isPhotoRemoved, reviewedPaths, revision,
  }, capture ? form.hasAnything : isChanged, saved => {
    if (!saved.ingredients) return;
    form.restore(saved); setIsPublic(saved.isPublic);
    if (capture) return;
    setPhoto(saved.imageUri ?? null, saved.isPhotoRemoved ?? false); setReviewedPaths(saved.reviewedPaths ?? []);
  }, capture ? undefined : saved => saved.title);
  useEffect(() => { if (capture && draft.available?.captureId === capture.id) draft.resume(); }, [capture?.resume, draft.available]);
  // Until this account's drafts can be reached there's nowhere to keep changes, so leaving still asks.
  const edits = useKeepEdits(isChanged && !inbox.ownerId);
  /** The changes are in the recipe, or let go of on purpose. */
  const finish = () => inbox.ownerId || capture ? draft.finish().catch(() => draft.leave()) : edits.allowLeave();

  const choosePhoto = useRecipePhoto({ ownerId: inbox.ownerId, onPick: uri => setPhoto(uri),
    onPutBack: recipe.thumbnail_url && photoUri !== recipe.thumbnail_url ? () => setPhoto(null) : undefined,
    onRemove: photoUri ? () => setPhoto(null, !!recipe.thumbnail_url) : undefined });

  /** One immutable version of the form: the publishing preview and the save describe the same recipe. */
  const snapshotOf = (publicly = isPublic): EditSnapshot => {
    const saved = form.toSave();
    const data: EditRecipeData = {
      ...saved, is_public: publicly, ...(isPhotoRemoved && !newImageUri && { remove_photo: true }),
      nutrition: nutrition.perServing, nutrition_total: nutrition.total, nutrition_serving_basis: nutrition.basis, nutrition_assumptions: nutrition.assumptions,
      nutrition_recalculated: nutrition.isNew && !form.isNutritionStale, nutrition_model: nutrition.model,
    };
    if (reviewing) {
      if (!Number.isInteger(recipe.content_revision) || Number(recipe.content_revision) < 1) throw new Error('Review details are out of date. Close this screen and try again.');
      data.review_content_revision = Number(recipe.content_revision);
      data.verified_paths = getRecipeFieldReviewProgress({
        title: words.title, servings: words.servings, prepTime: words.prepTime, cookTime: words.cookTime, totalTime: words.totalTime,
        reviewedScalarPaths: new Set(reviewedPaths), components: editor.parts, ingredients: editor.ingredients, steps: editor.steps,
      }).verifiedPaths;
    }
    const preview = {
      ...recipe, thumbnail_url: photoUri,
      extracted: { ...recipe.extracted, title: saved.title || recipe.extracted.title, components: saved.components, equipment: saved.equipment ?? recipe.extracted.equipment },
    };
    return {
      data, imageUri: newImageUri,
      captureRequest: capture ? JSON.parse(JSON.stringify({ capture_id: capture.id, original_pages: capture.originalPages,
        source_type: capture.recipe.source_type === 'text' ? 'text' : 'photo', is_public: data.is_public, extracted: applyCaptureEdits(capture.recipe.extracted, data) })) : undefined,
      // A capture's pages are never published, and its cook's name is only known to the server.
      publishingPreview: formatPublishDisclosure(capture ? OCR_PUBLISH_DISCLOSURE : getPublishDisclosure(preview)),
    };
  };

  const refreshRecipe = () => {
    for (const queryKey of [['recipes'], ['recipe', id], ['recipe-original', id], ['recipeVersions', 'list', id], ['recipeVersions', 'count', id],
      // Everywhere else its name and photo show.
      ['savedRecipes'], ['discover'], ['collections'], ['meal-plans'], ['recipeShareLink'], ['similarRecipes']]) queryClient.invalidateQueries({ queryKey });
  };
  /** From the tap on Save until it fails or the page leaves. */
  const submitting = useRef(false);
  const editMutation = useMutation({
    mutationFn: ({ data, imageUri, captureRequest }: EditSnapshot) => {
      guard();
      if (!capture) return api.editRecipe(id!, data, imageUri, guard);
      if (!captureRequest) throw new Error('Missing capture snapshot');
      return api.saveCapturedRecipe({ ...captureRequest, requestGuard: guard });
    },
    onSuccess: async (updated) => {
      if (capture) {
        guard();
        invalidateCreatedRecipeQueries(queryClient, updated.id);
        const matching = inbox.entries.find(entry => entry.id === capture.id && entry.ownerId === capture.ownerId);
        if (matching) { await importInbox.patch(capture.id, { state: 'accepted', recipeId: updated.id, error: undefined }); guard(); }
        await draft.finish(); await privateRecipeDrafts.remove(privateRecipeDrafts.lease(capture.ownerId), capture.recipe.source_type === 'text' ? 'paste' : 'scan'); guard(); router.replace(`/recipe/${updated.id}`);
        showToast({ message: 'Recipe saved', tone: 'success' }); return;
      }
      // Retire reads started before the save, then replace every current-owner detail variant before leaving.
      await queryClient.cancelQueries({ queryKey: ['recipe', id] });
      queryClient.setQueriesData<Recipe>({ queryKey: ['recipe', id] }, updated);
      // The recipe's own page, which Save goes back to, so it never opens on the words and photo from before.
      await queryClient.cancelQueries({ queryKey: [...recipeKeys.details(), id] });
      queryClient.setQueriesData<Recipe>({ queryKey: [...recipeKeys.details(), id] }, before => before && { ...before, ...updated });
      refreshRecipe();
      if (!alive.current) return;
      await finish();
      if (!alive.current) return;
      if (updated.review_state === 'source_incomplete') {
        // Kept private as a draft: an outcome to read, not a passing confirmation.
        Alert.alert('Saved', 'Saved as a private draft. Add the missing ingredients or instructions whenever you’re ready.', [{ text: 'OK', onPress: () => { if (alive.current) router.back(); } }]);
        return;
      }
      router.back();
      showToast({ message: 'Recipe updated', tone: 'success' });
    },
    onError: async (error: unknown, snapshot: EditSnapshot) => {
      if (!alive.current) return;
      if (capture && captureSaveFailure(error).kind !== 'invalid') {
        // Still saving until the capture is safe: a second tap would send it twice.
        try { router.replace(await recoverFailedCaptureSave(error, snapshot.captureRequest!, capture, guard, draft.leave)); return; } catch { /* Said below; the form still holds it. */ }
      }
      submitting.current = false;
      Alert.alert('Couldn’t save recipe', getApiErrorMessage(error, 'Failed to update recipe'));
    },
  });
  const restoreMutation = useMutation({
    mutationFn: () => api.restoreOriginalRecipe(id!, guard),
    onSuccess: async () => {
      refreshRecipe();
      if (!alive.current) return;
      await finish();
      router.back();
      showToast({ message: 'Restored the original version', tone: 'success' });
    },
    onError: (error: Error) => {
      if (alive.current) Alert.alert('Couldn’t restore the original', error.message || 'Your recipe wasn’t changed. Please try again.');
    },
  });

  const approvedPreview = useRef<string | null>(null);
  const submit = async () => {
    if (!alive.current || submitting.current) return;
    submitting.current = true;
    Keyboard.dismiss();
    let snapshot: EditSnapshot;
    try { snapshot = snapshotOf(); } catch (error) {
      submitting.current = false;
      Alert.alert('Check this recipe', error instanceof Error ? error.message : 'Some details couldn’t be prepared for saving.');
      return;
    }
    if (isPublic && (capture || !recipe.is_public) && (!snapshot.publishingPreview || approvedPreview.current !== snapshot.publishingPreview)) {
      if (!snapshot.publishingPreview) { submitting.current = false; return; }
      if (await requestPublishing(snapshot.publishingPreview)) approvedPreview.current = snapshot.publishingPreview;
      else if (didChoosePrivate()) { approvedPreview.current = null; setIsPublic(false); snapshot = snapshotOf(false); }
      else { submitting.current = false; return; }
    }
    if (alive.current) editMutation.mutate(snapshot);
  };
  const isIncomplete = recipe.review_state === 'source_incomplete';
  const [needs] = useState({ needsIngredient: form.hasIngredients && !isIncomplete, needsStep: form.hasSteps && !isIncomplete });
  const save = () => {
    if (capture && (!draft.ready || draft.available)) { Alert.alert('Private draft', 'Wait for your draft to load, then Resume or Discard it.'); return; }
    if (newer) { Alert.alert('Recipe changed', 'Your edits are still here. Reload the latest recipe before saving.'); return; }
    if (!form.asksForMissing(needs)) void submit();
  };
  const isSaving = editMutation.isPending || isCheckingDisclosure;

  const changeVisibility = async () => {
    if (isPublic) {
      // Nothing changes until Save, and the line under the switch says what will.
      approvedPreview.current = null;
      setIsPublic(false);
      return;
    }
    if (!capture && recipe.is_public) { setIsPublic(true); return; }
    let preview: string | null = null;
    try { preview = snapshotOf().publishingPreview; } catch { return; }
    if (preview && await requestPublishing(preview)) { approvedPreview.current = preview; setIsPublic(true); }
  };
  const askToRestore = () => Alert.alert('Restore the original?',
    `This will put back the recipe as it was first imported. The last saved version stays in Version history.${isChanged ? ' The changes you haven’t saved are lost.' : ''}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Restore', style: 'destructive', onPress: () => restoreMutation.mutate() },
    ]);
  const askToReload = () => Alert.alert('Reload recipe?', 'This replaces your unsaved changes with the latest saved recipe.', [
    { text: 'Keep editing', style: 'cancel' },
    { text: 'Reload', style: 'destructive', onPress: () => { if (alive.current) void finish().then(onReload); } },
  ]);

  // Once the keyboard is up, so the whole field stays above it and not just the line being typed.
  const equipmentTop = useRef<number | null>(null);
  const showEquipment = () => { if (equipmentTop.current !== null) place.scroll.current?.scrollTo({ y: Math.max(0, equipmentTop.current - spacing.md), animated: false }); };
  useEffect(() => {
    if (focus !== 'equipment') return;
    const shown = Keyboard.addListener('keyboardDidShow', () => { shown.remove(); showEquipment(); });
    return () => shown.remove();
  }, [focus]);

  let status: ReactNode = null;
  if (newer) status = <RNView style={styles.newer} accessibilityRole="alert">
    <Text>This recipe changed elsewhere. Your edits are kept.</Text>
    <TouchableOpacity style={styles.reload} accessibilityRole="button" accessibilityLabel="Reload latest recipe" onPress={askToReload}>
      <Text style={{ color: colors.actionText }}>Reload latest recipe</Text>
    </TouchableOpacity>
  </RNView>;

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: capture ? 'Edit captured recipe' : 'Edit recipe',
          headerRight: () => (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Save" accessibilityState={{ busy: isSaving, disabled: isSaving }} onPress={save} disabled={isSaving} style={styles.headerSave}>
              {isSaving ? <ActivityIndicator size="small" color={colors.actionText} />
                : <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.headerSaveText, { color: colors.actionText }]}>Save</Text>}
            </TouchableOpacity>
          ),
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
            {capture ? <RecipeDraftNotice form draft={draft} /> : <RecipeDraftNotice draft={draft} edits={{ isOutdated: !!draft.available && draft.available.revision !== revision }} />}
            {status}
            {!capture && <PhotoField uri={photoUri} onPress={choosePhoto} />}
            <TitleField value={words.title} onChange={value => type('title', value)} inputRef={input => editor.actions.register('title', input)} />
            <BasicsFields values={words} onChange={(key: keyof Basics, value) => type(key, value)} />
            <RecipeListsEditor editor={editor} place={place} canConfirmBlank={!capture} amountsNote={scaled.isScaled && recipe.extracted.servings
              ? <Text style={[editorStyles.sectionHint, { color: colors.textSecondary }]}>{`These are the original amounts, for ${servingsLabel(recipe.extracted.servings)}. The recipe page shows them for ${scaled.currentServings}.`}</Text> : null} />
            <EquipmentField autoFocus={focus === 'equipment'} onLayout={(event) => {
              const isFirst = equipmentTop.current === null;
              equipmentTop.current = event.nativeEvent.layout.y;
              if (isFirst && focus === 'equipment') showEquipment();
            }} value={words.equipment} onChangeText={value => setWord('equipment', value)} styles={{ section: editorStyles.section, label: [editorStyles.sectionTitle, editorStyles.sectionTitleAlone],
              input: [editorStyles.input, editorStyles.tall, { backgroundColor: colors.backgroundSecondary, color: colors.text, borderColor: colors.border }] }} />
            <NotesField value={words.notes} onChange={value => setWord('notes', value)} />
            <TagsField value={words.tags} onChange={value => setWord('tags', value)} busy={form.isSuggesting} disabled={!form.hasIngredients} onSuggest={() => { void form.suggestTags(); }} />
            <NutritionField busy={form.isEstimating} disabled={!form.hasIngredients} onEstimate={() => { void form.estimateNutrition(); }} isStale={form.hasNutrition && form.isNutritionStale}
              panel={form.hasNutrition ? {
                nutrition: { ...(!nutrition.isNew ? recipe.extracted.nutrition : {}), perServing: normalizeNutritionValues(nutrition.perServing), total: normalizeNutritionValues(nutrition.total),
                  servingBasis: nutrition.basis, assumptions: nutrition.assumptions },
                metadata: { status: form.isNutritionStale ? 'stale' : nutrition.isNew ? 'current' : recipe.extracted.derivedData?.nutrition?.status },
              } : null} />
            {/* A copy saved from someone's link stays private (only its cook can publish it). */}
            {isSharedCopy(recipe) ? (
              <RNView style={[styles.shared, { backgroundColor: colors.backgroundSecondary }]} accessible accessibilityLabel={`Private recipe. ${SHARED_COPY_PUBLISH_NOTE}`}>
                <Ionicons name="lock-closed-outline" size={24} color={colors.textMuted} />
                <RNView style={styles.sharedWords}>
                  <Text style={styles.sharedTitle}>Private recipe</Text>
                  <Text style={[styles.sharedNote, { color: colors.textSecondary }]}>{SHARED_COPY_PUBLISH_NOTE}</Text>
                </RNView>
              </RNView>
            ) : (
              <RecipeVisibilitySelector compact value={isPublic ? 'public' : 'private'} disabled={isSaving}
                note={!capture && recipe.is_public && !isPublic ? 'When you save, people who saved it and links you’ve sent can’t open it anymore.' : undefined}
                onChange={value => { if ((value === 'public') !== isPublic) void changeVisibility(); }} />
            )}
            <SaveButton title={capture ? (isPublic ? 'Publish' : 'Save private') : 'Save changes'} busy={isSaving} onPress={save} />
            {/* For extracted recipes that have been edited. */}
            {originalStatus?.has_original && (
              <TouchableOpacity style={[styles.restore, { borderColor: colors.warning }]} accessibilityRole="button" accessibilityLabel="Restore original version"
                accessibilityState={{ busy: restoreMutation.isPending, disabled: restoreMutation.isPending }} onPress={askToRestore} disabled={restoreMutation.isPending}>
                {restoreMutation.isPending ? <ActivityIndicator size="small" color={colors.warning} /> : <>
                  <Ionicons name="refresh" size={20} color={colors.warning} />
                  <Text style={[styles.restoreText, { color: colors.warning }]}>Restore original version</Text>
                </>}
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  message: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: spacing.md, padding: layout.margin },
  loadingText: { textAlign: 'center', fontSize: fontSize.md },
  content: { padding: layout.margin },
  headerSave: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  headerSaveText: { fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  newer: { paddingBottom: spacing.md },
  reload: { minHeight: 44, justifyContent: 'center' },
  shared: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, marginBottom: spacing.md },
  sharedWords: { flex: 1, gap: 2 },
  sharedTitle: { fontSize: 17, lineHeight: 22, fontWeight: fontWeight.semibold },
  sharedNote: { fontSize: 15, lineHeight: 20 },
  restore: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1, borderRadius: radius.md },
  restoreText: { flexShrink: 1, fontSize: fontSize.md, fontWeight: fontWeight.medium },
});

export default function EditRecipeScreen() {
  return <PublishingConfirmationProvider><EditRecipeScreenContent /></PublishingConfirmationProvider>;
}
