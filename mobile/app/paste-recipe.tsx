import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { TextInput } from '@/components/Themed';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { useContext, useEffect, useState, useRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View as RNView,
  useWindowDimensions,
} from 'react-native';
import Ionicons from '@/components/Icon';
import * as Clipboard from 'expo-clipboard';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Chip, Text, TextScaleContext, useColors } from '@/components/Themed';
import { fontFamily, fontSize, fontWeight, radius, spacing } from '@/constants/Colors';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import { RecipeVisibilitySelector } from '@/components/RecipeVisibilitySelector';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import { OCR_PUBLISH_DISCLOSURE } from '@/lib/ocrReview';
import { formatPublishDisclosure } from '@/lib/recipePublishing';
import { CaptureAccountChangedError, saveCaptureOrRecover } from '@/lib/captureSave';
import { useLocations, useSaveCapturedRecipe } from '@/hooks/useRecipes';
import { api } from '@/lib/api';
import {
  MAX_PASTED_RECIPE_CHARS,
  canExtractPastedRecipe,
  normalizePastedRecipeText,
} from '@/lib/textCapture';
import { consumePendingShareCapture } from '@/lib/shareCapture';
import { importInbox } from '@/lib/importInbox';
import { useImportInbox } from '@/hooks/useImportInbox';

function PasteRecipeScreenContent() {
  const generation = useRecipeOwnerGeneration();
  return <PasteRecipeForm key={generation} />;
}
function PasteRecipeForm() {
  const router = useRouter();
  const colors = useColors();
  const largeText = useWindowDimensions().fontScale * useContext(TextScaleContext) >= 1.6;
  const insets = useSafeAreaInsets();
  const pillRoom = useTimerPillRoom();
  const params = useLocalSearchParams<{
    location?: string;
    isPublic?: string;
    captureToken?: string;
    inboxCaptureId?: string;
  }>();
  const { data: locationsData } = useLocations();
  const saveCapturedRecipe = useSaveCapturedRecipe();
  const inbox = useImportInbox();
  const captureOwner = useRef({ ownerId: inbox.ownerId, mounted: true });
  captureOwner.current.ownerId = inbox.ownerId;
  useEffect(() => {
    captureOwner.current.mounted = true;
    return () => { captureOwner.current.mounted = false; };
  }, []);
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();

  const importInFlight = useRef(false);
  const loadedInboxCapture = useRef<string | null>(null);
  const [recipeText, setRecipeText] = useState('');
  const [isPublic, setIsPublic] = useState(params.inboxCaptureId ? false : params.isPublic !== 'false');
  const [selectedLocation, setSelectedLocation] = useState(params.location || 'Guam');
  const [isExtracting, setIsExtracting] = useState(false);
  useEffect(() => { setIsExtracting(false); importInFlight.current = false; }, [inbox.ownerId]);

  useEffect(() => {
    if (!params.inboxCaptureId || loadedInboxCapture.current === params.inboxCaptureId) return;
    const entry = inbox.entries.find((item) => item.id === params.inboxCaptureId && item.ownerId === inbox.ownerId);
    if (entry?.capture.kind === 'text') {
      loadedInboxCapture.current = entry.id;
      setRecipeText(normalizePastedRecipeText(entry.capture.text));
      setIsPublic(entry.preferences?.isPublic ?? false);
      setSelectedLocation(entry.preferences?.location || 'Guam');
    }
  }, [params.inboxCaptureId, inbox.entries, inbox.ownerId]);

  useEffect(() => {
    if (!params.captureToken) return;
    const capture = consumePendingShareCapture(params.captureToken);
    router.setParams({ captureToken: undefined });
    if (capture?.kind === 'text') {
      setRecipeText(normalizePastedRecipeText(capture.text));
    }
  }, [params.captureToken, router]);

  const normalizedRecipeText = normalizePastedRecipeText(recipeText);
  const characterCount = normalizedRecipeText.length;
  const isOverLimit = characterCount > MAX_PASTED_RECIPE_CHARS;
  const canExtract = canExtractPastedRecipe(recipeText) && !isExtracting && !isCheckingDisclosure;

  const locations = locationsData?.locations?.length
    ? locationsData.locations.slice().sort((a, b) => {
        if (a.name === 'Guam') return -1;
        if (b.name === 'Guam') return 1;
        return 0;
      })
    : [{ code: 'GU', name: 'Guam' }];

  const draft = usePrivateRecipeDraft(inbox.ownerId, 'paste', { recipeText, isPublic, selectedLocation }, !!recipeText.trim(), saved => {
    setRecipeText(saved.recipeText ?? ''); setIsPublic(saved.isPublic); setSelectedLocation(saved.selectedLocation);
  }, saved => (saved.recipeText ?? '').trim().split('\n')[0].slice(0, 60));

  const handlePaste = async () => {
    try {
      const clipboardText = normalizePastedRecipeText(await Clipboard.getStringAsync());
      if (!clipboardText) {
        Alert.alert('Nothing to paste', 'Copy the recipe text first, then try again.');
        return;
      }
      setRecipeText(clipboardText);
    } catch {
      Alert.alert('Paste failed', 'Could not read the clipboard. You can still type or paste into the box.');
    }
  };

  const handleExtract = async () => {
    if (!canExtract || importInFlight.current || !draft.ready) return;
    const originalOwner = inbox.ownerId;
    if (!originalOwner) { Alert.alert('Sign in to import', 'Please sign in and wait for your recipe library to load.'); return; }
    const guardOwner = () => {
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) throw new CaptureAccountChangedError();
    };
    importInFlight.current = true;
    let requestedPublic = isPublic;
    if (requestedPublic) {
      const allowed = await requestPublishing(formatPublishDisclosure(OCR_PUBLISH_DISCLOSURE), { agreementOnly: true });
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;
      if (!allowed) {
        if (!didChoosePrivate()) { importInFlight.current = false; return; }
        requestedPublic = false;
        setIsPublic(false);
      }
    }
    if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;

    Keyboard.dismiss();
    setIsExtracting(true);
    try {
      guardOwner();
      const result = await api.extractRecipeFromText(
        normalizedRecipeText,
        selectedLocation,
      );
      guardOwner();
      if (!result.success || !result.recipe) {
        Alert.alert(
          'Couldn’t build a recipe',
          result.error || 'Make sure the pasted text includes ingredients and cooking steps.',
        );
        return;
      }

      const destination = await saveCaptureOrRecover({
        extracted: result.recipe,
        source_type: 'text',
        is_public: requestedPublic,
        capture_id: params.inboxCaptureId,
        expected_owner_id: originalOwner, requestGuard: guardOwner,
      }, selectedLocation, saveCapturedRecipe.mutateAsync);
      guardOwner();
      if (params.inboxCaptureId && typeof destination === 'string') {
        await importInbox.patch(params.inboxCaptureId, { state: 'accepted', recipeId: destination.split('/').pop() });
      }
      guardOwner();
      if (typeof destination === 'string') await draft.finish();
      guardOwner();
      router.replace(destination);
    } catch (error: any) {
      if (error instanceof CaptureAccountChangedError || !captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;
      const message = error?.response?.status === 413
        ? 'That text is too large. Shorten it to the recipe itself and try again.'
        : error?.response?.data?.detail || error?.message || 'Please try again.';
      Alert.alert('Couldn’t import this recipe', message);
    } finally {
      if (captureOwner.current.ownerId === originalOwner) importInFlight.current = false;
      if (captureOwner.current.mounted && captureOwner.current.ownerId === originalOwner) setIsExtracting(false);
    }
  };

  return (
    <RNView style={[styles.container, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: 'Paste recipe text', headerBackTitle: 'Cancel' }} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl + pillRoom }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <RNView style={[styles.introCard, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}>
            {/* At large text the words need this room more than the picture does. */}
            {!largeText && <RNView style={[styles.introIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="document-text-outline" size={26} color={colors.accent} />
            </RNView>}
            <RNView style={styles.introCopy}>
              <Text style={[styles.introTitle, { color: colors.text }]}>Paste the whole recipe</Text>
              <Text style={[styles.introBody, { color: colors.textSecondary }]}>Copy a caption, DM, note, or recipe post. AI will organize the ingredients and steps, then save your recipe.</Text>
            </RNView>
          </RNView>

          <RNView style={styles.sectionHeader}>
            <Text style={[styles.label, { color: colors.text }]}>Recipe text</Text>
            <TouchableOpacity
              style={[styles.pasteButton, { backgroundColor: colors.tint + '14' }]}
              onPress={handlePaste}
              disabled={isExtracting}
              accessibilityRole="button"
              accessibilityLabel="Paste recipe text from clipboard"
            >
              <Ionicons name="clipboard-outline" size={16} color={colors.actionText} />
              <Text style={[styles.pasteButtonText, { color: colors.actionText }]}>Paste</Text>
            </TouchableOpacity>
          </RNView>

          <TextInput
            value={recipeText}
            onChangeText={setRecipeText}
            placeholder={'Recipe title\n\nIngredients\n- 2 cups...\n\nInstructions\n1. Mix...'}
            placeholderTextColor={colors.textMuted}
            multiline
            editable={!isExtracting}
            autoCapitalize="sentences"
            autoCorrect
            textAlignVertical="top"
            style={[
              styles.textInput,
              {
                color: colors.text,
                backgroundColor: colors.backgroundElevated,
                borderColor: isOverLimit ? colors.error : colors.border,
              },
            ]}
            accessibilityLabel="Pasted recipe text"
          />
          <RNView style={[styles.inputMeta, largeText && styles.inputMetaStacked]}>
            <Text style={[styles.inputHint, largeText && styles.inputHintStacked, { color: colors.textMuted }]}>Include both ingredients and instructions for the best result.</Text>
            <Text style={[styles.characterCount, { color: isOverLimit ? colors.error : colors.textMuted }]}>{characterCount.toLocaleString()} / {MAX_PASTED_RECIPE_CHARS.toLocaleString()}</Text>
          </RNView>

          <RNView style={[styles.privacyNotice, { backgroundColor: colors.accentSoft, borderColor: colors.accent + '55' }]}>
            <Ionicons name="shield-checkmark-outline" size={20} color={colors.accent} />
            <Text style={[styles.privacyText, { color: colors.textSecondary }]}>The text is sent to our AI provider to import your recipe. Pending shared text stays on this device until you import or remove it.</Text>
          </RNView>

          <RNView style={styles.section}>
            <Text style={[styles.label, { color: colors.text }]}>Location for cost estimates</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.locationRow}>
              {locations.map((location) => (
                <Chip
                  key={location.code}
                  label={location.name}
                  accessibilityRole="radio"
                  selected={selectedLocation === location.name}
                  onPress={() => !isExtracting && setSelectedLocation(location.name)}
                />
              ))}
            </ScrollView>
          </RNView>

          {isOverLimit && (
            <Text style={[styles.limitError, { color: colors.error }]}>Shorten the pasted text before importing.</Text>
          )}

          <RecipeDraftNotice form draft={draft} />
          <RecipeVisibilitySelector compact
            value={isPublic ? 'public' : 'private'}
            onChange={(value) => setIsPublic(value === 'public')}
            disabled={isExtracting || isCheckingDisclosure}
          />

          <Button
            title={isExtracting ? 'Importing recipe...' : 'Import recipe'}
            onPress={handleExtract}
            disabled={!canExtract || !draft.ready}
            loading={isExtracting}
            size="lg"
          />
          <RNView style={styles.reviewPromise}>
            {isExtracting ? <ActivityIndicator size="small" color={colors.actionText} /> : <Ionicons name="eye-outline" size={16} color={colors.textMuted} />}
            <Text style={[styles.reviewPromiseText, { color: colors.textMuted }]}>Your recipe saves automatically. Any uncertain details will be highlighted.</Text>
          </RNView>
        </ScrollView>
      </KeyboardAvoidingView>
    </RNView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  content: { padding: spacing.lg },
  introCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: spacing.lg,
    marginBottom: spacing.xl,
  },
  introIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  introCopy: { flex: 1, gap: spacing.xs },
  introTitle: { fontSize: fontSize.xl, fontFamily: fontFamily.displaySemibold },
  introBody: { fontSize: fontSize.sm, lineHeight: 20 },
  sectionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  label: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold, marginBottom: spacing.sm },
  pasteButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
  },
  pasteButtonText: { flexShrink: 1, fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  textInput: {
    minHeight: 280,
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: spacing.md,
    fontSize: fontSize.md,
    fontFamily: fontFamily.regular,
    lineHeight: 22,
  },
  inputHintStacked: { flex: 0 },
  inputMetaStacked: { flexDirection: 'column' },
  inputMeta: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  inputHint: { flex: 1, fontSize: fontSize.xs, lineHeight: 17 },
  characterCount: { fontSize: fontSize.xs, fontFamily: fontFamily.medium, fontWeight: '500' },
  privacyNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginVertical: spacing.lg,
  },
  privacyText: { flex: 1, fontSize: fontSize.xs, lineHeight: 18 },
  section: { marginBottom: spacing.lg },
  locationRow: { gap: spacing.sm, paddingRight: spacing.lg },
  limitError: { fontSize: fontSize.sm, marginBottom: spacing.sm, textAlign: 'center' },
  reviewPromise: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
  },
  reviewPromiseText: { fontSize: fontSize.xs, textAlign: 'center', lineHeight: 18 },
});

export default function PasteRecipeScreen() {
  return <PublishingConfirmationProvider><PasteRecipeScreenContent /></PublishingConfirmationProvider>;
}
