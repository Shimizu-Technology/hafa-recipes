import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { privateRecipeDrafts } from '@/lib/privateRecipeDrafts';
import { importInbox } from '@/lib/importInbox';
import { useImportInbox } from '@/hooks/useImportInbox';
/**
 * Capture Review Screen
 * 
 * Shows a recipe extracted from images or pasted text before it is saved.
 */

import { useState, useEffect, useRef } from 'react';
import { randomUUID } from 'expo-crypto';
import {
  StyleSheet,
  ScrollView,
  View as RNView,
  Alert,
  TouchableOpacity,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { formatIngredientAmount, spokenQuantity } from '@/lib/quantityPresentation';

import { View, Text, Button, useColors } from '@/components/Themed';
import {
  RecipeVisibilitySelector,
  type RecipeVisibility,
} from '@/components/RecipeVisibilitySelector';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';
import { reportScreenDock } from '@/lib/bottomOverlay';
import { useSaveCapturedRecipe } from '@/hooks/useRecipes';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { formatPublishDisclosure } from '@/lib/recipePublishing';
import { getOcrPublishDisclosure } from '@/lib/ocrReview';
import { CaptureAccountChangedError, captureSaveFailure } from '@/lib/captureSave';

function OCRReviewScreenContent() {
  const generation = useRecipeOwnerGeneration();
  const params = useLocalSearchParams<{ captureId?: string; recipe?: string; captureOwnerId?: string }>();
  const { ownerId } = useImportInbox();
  const route = params.captureId ?? params.recipe;
  const origin = useRef({ route, owner: params.captureOwnerId ?? ownerId });
  if (origin.current.route !== route) origin.current = { route, owner: params.captureOwnerId ?? ownerId };
  if (!origin.current.owner && ownerId === JSON.parse(generation)[1]) origin.current.owner = ownerId;
  return <OCRReviewContent key={generation} originalOwner={origin.current.owner} />;
}

function OCRReviewContent({ originalOwner }: { originalOwner: string | null }) {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // The cook timer pill and toasts sit above this screen's own bar.
  const [barHeight, setBarHeight] = useState(0);
  const [barOwner] = useState(() => ({}));
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return undefined;
    reportScreenDock(barOwner, barHeight, 'window');
    return () => reportScreenDock(barOwner, 0);
  }, [focused, barOwner, barHeight]);
  const {
    recipe: recipeParam,
    location,
    isPublic: isPublicParam,
    sourceType: sourceTypeParam,
    saveFailed,
    captureId: captureIdParam,
    captureOwnerId,
    saveErrorKind,
    saveErrorMessage,
    draftStorageError, originalPages, savedRecipeId,
  } = useLocalSearchParams<{
    recipe: string;
    location: string;
    isPublic?: string;
    sourceType?: 'photo' | 'text';
    saveFailed?: string;
    captureId?: string;
    captureOwnerId?: string;
    saveErrorKind?: string;
    saveErrorMessage?: string;
    draftStorageError?: string; originalPages?: string; savedRecipeId?: string;
  }>();
  useEffect(() => { if (draftStorageError) Alert.alert('Draft not saved on this device', draftStorageError); }, [draftStorageError]);
  const authority = useRecipeOwnerGeneration();
  const activeOwner = JSON.parse(authority)[1] as string | null;
  const inbox = useImportInbox();
  const boundOwner = useRef<string | null>(captureOwnerId ?? originalOwner);
  if (!boundOwner.current && inbox.ownerId) boundOwner.current = inbox.ownerId;
  const captureOwner = useRef({ ownerId: inbox.ownerId, mounted: true });
  captureOwner.current.ownerId = inbox.ownerId;
  useEffect(() => {
    captureOwner.current.mounted = true;
    return () => { captureOwner.current.mounted = false; };
  }, []);
  const guardOwner = () => {
    if (!admitted || !boundOwner.current || !captureOwner.current.mounted || captureOwner.current.ownerId !== boundOwner.current) throw new CaptureAccountChangedError();
  };
  const admitted = !!boundOwner.current && boundOwner.current === activeOwner && inbox.ownerId === activeOwner;
  const sourceType = sourceTypeParam === 'text' ? 'text' : 'photo';
  const isTextCapture = sourceType === 'text';

  const saveInFlight = useRef(false);
  const [recipe, setRecipe] = useState<any>(null);
  const [isPublic, setIsPublic] = useState(isPublicParam !== 'false');
  const [isSaving, setIsSaving] = useState(false);
  const [captureId, setCaptureId] = useState(() => captureIdParam ?? randomUUID());
  const [failure, setFailure] = useState<{ kind: string; message: string; savedRecipeId?: string } | null>(null);
  const attemptedSave = useRef(saveFailed === 'true');
  const canEdit = !attemptedSave.current || failure?.kind === 'invalid';
  const canRetry = failure?.kind !== 'invalid' && failure?.kind !== 'conflict' && failure?.kind !== 'pages';
  
  const saveCapturedRecipe = useSaveCapturedRecipe();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();

  const publishingConfirmed = useRef(false);

  const publishPreview = () => formatPublishDisclosure(getOcrPublishDisclosure(recipe || {}));

  const handleVisibilityChange = async (visibility: RecipeVisibility) => {
    if (!canEdit || saveInFlight.current) return;
    if (visibility === 'private') {
      publishingConfirmed.current = false;
      setIsPublic(false);
      return;
    }
    if (isPublic) return;
    if (!recipe) return;
    if (await requestPublishing(publishPreview(), { agreementOnly: true })) { publishingConfirmed.current = true; setIsPublic(true); }
  };

  useEffect(() => {
    if (recipeParam && admitted) {
      try {
        const parsed = JSON.parse(recipeParam);
        setRecipe(parsed);
        publishingConfirmed.current = false;
        setIsPublic(isPublicParam !== 'false');
        setCaptureId(captureIdParam ?? randomUUID());
        attemptedSave.current = saveFailed === 'true';
        setFailure(saveFailed === 'true' ? {
          kind: saveErrorKind ?? 'retry', savedRecipeId,
          message: saveErrorMessage ?? 'Your extracted recipe is still here. Retry saving without importing it again.',
        } : null);
      } catch {
        // User-facing alert is sufficient
        Alert.alert('Error', 'Failed to load recipe data');
        router.back();
      }
    }
  }, [admitted, captureIdParam, isPublicParam, recipeParam, router.back, saveErrorKind, saveErrorMessage, saveFailed, savedRecipeId]);

  const doSave = async () => {
    if (!recipe || !canRetry || saveInFlight.current || isCheckingDisclosure) return;
    try { guardOwner(); } catch (error) { Alert.alert('Account Changed', (error as Error).message); return; }
    saveInFlight.current = true;

    let publish = isPublic;
    if (publish && !publishingConfirmed.current) {
      const allowed = await requestPublishing(publishPreview(), { agreementOnly: true });
      if (!allowed) {
        if (!didChoosePrivate()) { saveInFlight.current = false; return; }
        publish = false;
        setIsPublic(false);
      } else publishingConfirmed.current = true;
    }

    setIsSaving(true);
    attemptedSave.current = true;
    try {
      guardOwner();
      const result = await saveCapturedRecipe.mutateAsync({
        extracted: recipe,
        source_type: sourceType,
        is_public: publish,
        capture_id: captureId,
        original_pages: originalPages ? JSON.parse(originalPages) : undefined,
        expected_owner_id: boundOwner.current!, requestGuard: guardOwner,
      });

      guardOwner();
      if (!result?.id) throw new Error('Save did not finish. Please retry.');
      const matchingCapture = inbox.entries.find((entry) => entry.id === captureId && entry.ownerId === boundOwner.current);
      if (matchingCapture) {
        await importInbox.patch(captureId, { state: 'accepted', recipeId: result.id, error: undefined });
        guardOwner();
      }
      const lease = privateRecipeDrafts.lease(boundOwner.current!);
      const recovery = await privateRecipeDrafts.read(lease, 'recovery'); guardOwner();
      if (recovery?.captureId === captureId) await privateRecipeDrafts.remove(lease, 'recovery', recovery);
      guardOwner();
      router.replace(`/recipe/${result.id}`);
    } catch (error: unknown) {
      if (error instanceof CaptureAccountChangedError) return;
      const nextFailure = captureSaveFailure(error);
      setFailure(nextFailure);
      Alert.alert('Save failed', nextFailure.message);
    } finally {
      saveInFlight.current = false;
      if (captureOwner.current.mounted && captureOwner.current.ownerId === boundOwner.current) setIsSaving(false);
    }
  };
  
  const keepWithoutPages = () => {
    const recipeId = failure?.savedRecipeId;
    if (!recipeId) return;
    Alert.alert('Continue without original pages?', 'The extracted recipe is already saved. This removes the local original pages for this scan.', [
      { text: 'Keep pages here', style: 'cancel' },
      { text: 'Continue without pages', style: 'destructive', onPress: () => {
        void (async () => {
          guardOwner();
          const lease = privateRecipeDrafts.lease(boundOwner.current!);
          const recovery = await privateRecipeDrafts.read(lease, 'recovery'); guardOwner();
          if (recovery?.captureId !== captureId) return;
          await privateRecipeDrafts.remove(lease, 'recovery', recovery); guardOwner();
          await importInbox.patch(captureId, { state: 'accepted', recipeId }).catch(() => undefined); guardOwner();
          router.replace(`/recipe/${recipeId}`);
        })().catch(() => Alert.alert('Could not finish', 'Your pages are still kept here. Try again.'));
      } },
    ]);
  };

  const handleEdit = () => {
    if (!canEdit || saveInFlight.current) return;
    try { guardOwner(); } catch (error) { Alert.alert('Account Changed', (error as Error).message); return; }
    // Replace review with add-recipe screen, preserving the capture origin.
    // Using replace so user doesn't come back to this screen after saving
    router.replace({
      pathname: '/edit-capture',
      params: {
        initialData: JSON.stringify(recipe),
        captureId,
        isPublic: isPublic ? 'true' : 'false',
        captureSource: sourceType,
        originalPages,
        captureOwnerId: boundOwner.current!,
      },
    });
  };

  if (!recipe || !admitted) {
    return (
      <RNView style={[styles.container, { backgroundColor: colors.background }]}>
        <Stack.Screen
          options={{
            title: 'Save Recipe',
            headerBackTitle: 'Back',
          }}
        />
        <RNView style={styles.loadingContainer}>
          <Text style={{ color: colors.textMuted }}>{admitted ? 'Loading...' : 'Account changed. Reopen this capture from its account.'}</Text>
        </RNView>
      </RNView>
    );
  }

  // Get all ingredients from components
  const allIngredients = recipe.components?.flatMap((c: any) => 
    c.ingredients?.map((i: any) => ({
      ...i,
      componentName: recipe.components.length > 1 ? c.name : null,
    })) || []
  ) || recipe.ingredients || [];

  // Get all steps from components
  const allSteps = recipe.components?.flatMap((c: any) =>
    c.steps?.map((s: string) => ({
      step: s,
      componentName: recipe.components.length > 1 ? c.name : null,
    })) || []
  ) || recipe.steps?.map((s: string) => ({ step: s, componentName: null })) || [];

  return (
    <RNView style={[styles.container, { backgroundColor: colors.background }]}>
      <Stack.Screen
        options={{
          title: 'Save Recipe',
          headerBackTitle: 'Cancel',
        }}
      />
      
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 136 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Review Banner */}
        <RNView style={[styles.successBanner, { backgroundColor: colors.warning + '18' }]}>
          <Ionicons name="alert-circle-outline" size={24} color={colors.warning} />
          <Text style={[styles.successText, { color: colors.text }]}>
            {failure ? 'Recipe extracted. Save needs attention.' : 'Your recipe is ready to save'}
          </Text>
        </RNView>

        <RNView style={[styles.reviewNotice, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}>
          <Ionicons name="eye-outline" size={20} color={colors.actionText} />
          <RNView style={styles.reviewNoticeText}>
            <Text style={[styles.reviewNoticeTitle, { color: colors.text }]}>{failure?.kind === 'invalid' ? 'Edit recipe details' : failure ? 'Saving your recipe' : 'Ready when you are'}</Text>
            <Text style={[styles.reviewNoticeBody, { color: colors.textMuted }]}>
              {failure
                ? failure.message
                : isTextCapture
                ? 'AI can misunderstand copied formatting or missing context. Håfa Recipes does not store the original pasted text with your saved recipe.'
                : 'AI can misread amounts, temperatures, or step order. Source screenshots are uploaded for extraction but are not attached to the saved recipe.'}
            </Text>
          </RNView>
        </RNView>

        {recipe.lowConfidence && recipe.confidenceWarning && (
          <RNView style={[styles.confidenceWarning, { borderColor: colors.warning, backgroundColor: colors.warning + '12' }]}>
            <Ionicons name="warning-outline" size={18} color={colors.warning} />
            <Text style={[styles.confidenceWarningText, { color: colors.text }]}>{recipe.confidenceWarning}</Text>
          </RNView>
        )}

        {/* Title */}
        <RNView style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.textMuted }]}>Title</Text>
          <Text style={[styles.title, { color: colors.text }]}>{recipe.title || 'Untitled Recipe'}</Text>
        </RNView>

        {/* Quick Info */}
        <RNView style={styles.quickInfo}>
          {recipe.servings && (
            <RNView style={[styles.quickInfoItem, { backgroundColor: colors.backgroundSecondary }]}>
              <Ionicons name="people" size={16} color={colors.actionText} />
              <Text style={[styles.quickInfoText, { color: colors.text }]}>
                {recipe.servings} servings
              </Text>
            </RNView>
          )}
          {recipe.times?.total && (
            <RNView style={[styles.quickInfoItem, { backgroundColor: colors.backgroundSecondary }]}>
              <Ionicons name="time" size={16} color={colors.actionText} />
              <Text style={[styles.quickInfoText, { color: colors.text }]}>
                {recipe.times.total}
              </Text>
            </RNView>
          )}
          {recipe.totalEstimatedCost && (
            <RNView style={[styles.quickInfoItem, { backgroundColor: colors.backgroundSecondary }]}>
              <Ionicons name="cash" size={16} color={colors.actionText} />
              <Text style={[styles.quickInfoText, { color: colors.text }]}>
                ~${recipe.totalEstimatedCost.toFixed(2)}
              </Text>
            </RNView>
          )}
        </RNView>

        {/* Ingredients */}
        <RNView style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Ingredients ({allIngredients.length})
          </Text>
          {allIngredients.map((ing: any, idx: number) => (
            <RNView key={idx} style={styles.ingredientRow}>
              <Text style={[styles.bullet, { color: colors.actionText }]}>•</Text>
              <Text accessibilityLabel={spokenQuantity(`${formatIngredientAmount(ing.quantity, ing.unit)} ${ing.name}${ing.notes ? ` (${ing.notes})` : ''}`)} style={[styles.ingredientText, { color: colors.text }]}>
                {formatIngredientAmount(ing.quantity, ing.unit)}{' '}
                {ing.name}
                {ing.notes && ` (${ing.notes})`}
              </Text>
            </RNView>
          ))}
        </RNView>

        {/* Steps */}
        <RNView style={styles.section}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Instructions ({allSteps.length} steps)
          </Text>
          {allSteps.map((item: any, idx: number) => (
            <RNView key={idx} style={styles.stepRow}>
              <RNView style={[styles.stepNumber, { backgroundColor: colors.tint }]}>
                <Text style={[styles.stepNumberText, { color: colors.onTint }]}>{idx + 1}</Text>
              </RNView>
              <Text style={[styles.stepText, { color: colors.text }]}>
                {item.step}
              </Text>
            </RNView>
          ))}
        </RNView>

        {/* Notes */}
        {recipe.notes && (
          <RNView style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Notes</Text>
            <Text style={[styles.notesText, { color: colors.textSecondary }]}>
              {recipe.notes}
            </Text>
          </RNView>
        )}

        <RecipeVisibilitySelector
          value={isPublic ? 'public' : 'private'}
          onChange={handleVisibilityChange}
          disabled={isSaving || isCheckingDisclosure || !canEdit}
        />

        {/* Hint */}
        <Text style={[styles.hint, { color: colors.textMuted }]}>
          {canEdit ? 'Tip: tap "Edit" to make changes before saving' : 'Retry saving first. You can change details and visibility on the saved recipe.'}
        </Text>
      </ScrollView>

      {/* Bottom Action Bar */}
      <RNView
        onLayout={event => setBarHeight(event.nativeEvent.layout.height)}
        style={[
          styles.bottomBar,
          {
            backgroundColor: colors.background,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom, spacing.lg),
          },
        ]}
      >
        <RNView style={styles.bottomBarButtons}>
          {failure?.kind === 'pages' && failure.savedRecipeId && <Button title="Continue without original pages" onPress={keepWithoutPages} />}
          {failure?.kind === 'conflict' && <Button title="Open Library" onPress={() => router.replace('/history')} />}
          {/* Edit Button */}
          {canEdit && <TouchableOpacity
            accessibilityRole="button"
            style={[styles.editButton, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
            onPress={handleEdit}
            disabled={isSaving || isCheckingDisclosure}
          >
            <Ionicons name="create-outline" size={20} color={colors.text} />
            <Text style={[styles.editButtonText, { color: colors.text }]}>Edit</Text>
          </TouchableOpacity>}
          
          {/* Save Button */}
          {canRetry && <RNView style={styles.saveButtonContainer}>
            <Button
              title={isSaving ? 'Saving...' : failure ? 'Retry Save' : isPublic ? 'Publish Recipe' : 'Save Private Recipe'}
              onPress={doSave}
              disabled={isSaving || isCheckingDisclosure}
              loading={isSaving}
              size="lg"
            />
          </RNView>}
        </RNView>
      </RNView>
    </RNView>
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
  },
  scrollContent: {
    padding: spacing.lg,
  },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.lg,
    gap: spacing.sm,
  },
  successText: {
    flex: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  reviewNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.lg,
  },
  reviewNoticeText: {
    flex: 1,
    gap: 2,
  },
  reviewNoticeTitle: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  reviewNoticeBody: {
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  confidenceWarning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    marginBottom: spacing.lg,
  },
  confidenceWarningText: {
    flex: 1,
    fontSize: fontSize.sm,
    lineHeight: 20,
  },
  section: {
    marginBottom: spacing.lg,
  },
  sectionLabel: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
    marginBottom: spacing.xs,
  },
  sectionTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.md,
  },
  title: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  quickInfo: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  quickInfoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    gap: spacing.xs,
  },
  quickInfoText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  ingredientRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: spacing.sm,
  },
  bullet: {
    fontSize: fontSize.lg,
    marginRight: spacing.sm,
    lineHeight: 22,
  },
  ingredientText: {
    flex: 1,
    fontSize: fontSize.md,
    lineHeight: 22,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: spacing.md,
  },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
    marginTop: 2,
  },
  stepNumberText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.bold,
  },
  stepText: {
    flex: 1,
    fontSize: fontSize.md,
    lineHeight: 24,
  },
  notesText: {
    fontSize: fontSize.md,
    lineHeight: 22,
    fontStyle: 'italic',
  },
  hint: {
    fontSize: fontSize.sm,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    padding: spacing.lg,
    borderTopWidth: 1,
  },
  bottomBarButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  editButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    gap: spacing.xs,
  },
  editButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  saveButtonContainer: {
    flex: 1,
  },
});

export default function OCRReviewScreen() {
  return <PublishingConfirmationProvider><OCRReviewScreenContent /></PublishingConfirmationProvider>;
}
