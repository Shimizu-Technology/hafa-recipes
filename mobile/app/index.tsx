import { askForAccess } from '@/lib/photoAccess';
import { captureUsageAction } from '@/lib/usageAnalytics';
import { PublishingConfirmationProvider } from '@/contexts/PublishingConfirmation';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
import { usePrivateRecipeDraft } from '@/hooks/usePrivateRecipeDraft';
import { RecipeDraftNotice } from '@/components/RecipeDraftNotice';
import { privateRecipeDrafts, preserveDraftImage } from '@/lib/privateRecipeDrafts';
import { legacyShareReceipts } from '@/lib/legacyShareReceipts';
import { useState, useEffect, useRef, useCallback } from 'react';
import * as Crypto from 'expo-crypto';
import * as Clipboard from 'expo-clipboard';
import {
  StyleSheet,
  useWindowDimensions,
  TouchableOpacity,
  Alert,
  Linking,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View as RNView,
  ActivityIndicator,
  Image,
  Keyboard,
} from 'react-native';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';
import { useAuth } from '@clerk/expo';
import * as ImagePicker from 'expo-image-picker';
import { ShareIntentModule } from 'expo-share-intent';

import { Card, IconButton, Text, Input, Button, useColors } from '@/components/Themed';
import ExtractionProgress from '@/components/ExtractionProgress';
import { StableLabel } from '@/components/StableLabel';
import { ImportSettingsPanel, ImportHelpPanel } from '@/components/ImportPanels';
import RecipeChatModal from '@/components/RecipeChatModal';
import { AskHafaPill } from '@/components/AssistantFloatingButton';
import { SignInBanner } from '@/components/SignInBanner';
import { useExtractionJobs, useLocations, useCheckDuplicate, useSaveCapturedRecipe, useRecipe, useToggleRecipeSharing } from '@/hooks/useRecipes';
import { showToast } from '@/lib/toast';
import { useImportPreferences } from '@/hooks/useImportPreferences';
import { getImportStatusPresentation } from '@/lib/importStatusPresentation';
import { useAsyncExtraction } from '@/contexts/ExtractionContext';
import { ImportActivityCard, isUnfinishedImport, importSourceLabel, importSourceDetail } from '@/components/ImportActivityCard';
import { spacing, fontSize, fontWeight, layout, radius, fontFamily } from '@/constants/Colors';
import { useScreenBar } from '@/hooks/useScreenBar';
import { useTimerPillRoom } from '@/lib/bottomOverlay';
import type { JobStatus } from '@/types/recipe';
import { api, type RecipeImageUpload } from '@/lib/api';
import { consumePendingShareCapture, stagePendingShareCapture } from '@/lib/shareCapture';
import { recipeLinkFrom } from '@/lib/recipeLink';
import { importInbox, type ImportInboxEntry } from '@/lib/importInbox';
import { useImportInbox } from '@/hooks/useImportInbox';
import { RecipeVisibilitySelector } from '@/components/RecipeVisibilitySelector';
import { CaptureAccountChangedError, saveCaptureOrRecover } from '@/lib/captureSave';
import { OCR_PUBLISH_DISCLOSURE } from '@/lib/ocrReview';
import { formatPublishDisclosure } from '@/lib/recipePublishing';
import { usePublishingDisclosure } from '@/hooks/usePublishingDisclosure';
import {
  getImageImportFailurePresentation,
} from '@/lib/imageImportClassification';

function ExtractScreenRoute() {
  const generation = useRecipeOwnerGeneration();
  return <ExtractScreenContent key={generation} />;
}

function ExtractScreenContent() {
  const router = useRouter();
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { isSignedIn, isLoaded: isAuthLoaded } = useAuth();
  const { sharedUrl, sharedReceiptId, captureToken, inboxCaptureId, entry, show } = useLocalSearchParams<{
    /** 'imports' puts unfinished imports first, for the Library's chips about them. */
    show?: 'imports';
    entry?: 'scan' | 'photos';
    sharedUrl?: string;
    sharedReceiptId?: string;
    captureToken?: string;
    inboxCaptureId?: string;
  }>();

  const handleWebsiteSupportPress = () => {
    Linking.openURL('mailto:support@shimizu-technology.com?subject=H%C3%A5fa%20Recipes%20website%20extraction%20issue');
  };

  // All hooks must be called unconditionally
  const [url, setUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [panel, setPanel] = useState<'settings' | 'help' | null>(null);
  const [showChat, setShowChat] = useState(false);
  const [hasOpenedChat, setHasOpenedChat] = useState(false);
  useEffect(() => {
    if (!isSignedIn) { setShowChat(false); setHasOpenedChat(false); }
  }, [isSignedIn]);
  const [showProgressDetails, setShowProgressDetails] = useState(false);
  const [openedAt] = useState(Date.now);
  const shownAsCurrent = useRef(new Set<string>());
  const importScroll = useRef<ScrollView>(null);
  const composerTop = useRef(0);
  const linkFocused = useRef(false);
  useEffect(() => {
    const subscription = Keyboard.addListener('keyboardDidShow', () => {
      if (linkFocused.current) importScroll.current?.scrollTo({ y: composerTop.current, animated: true });
    });
    return () => subscription.remove();
  }, []);
  const inbox = useImportInbox();
  const preferences = useImportPreferences(inbox.ownerId);
  const latestPreferences = useRef(preferences);
  latestPreferences.current = preferences;
  const captureOwner = useRef({ ownerId: inbox.ownerId, mounted: true });
  captureOwner.current.ownerId = inbox.ownerId;
  useEffect(() => {
    captureOwner.current.mounted = true;
    return () => { captureOwner.current.mounted = false; };
  }, []);
  const [selectedLocation, setSelectedLocation] = useState('Guam');
  // Private until the account default is known. Until the person picks a visibility for this draft, it follows
  // Settings, even while this screen stays open; a pick lasts until the draft is submitted, cleared or the account changes.
  const [isPublic, setIsPublic] = useState(false);
  const visibilityTouched = useRef(false);
  const chooseVisibility = (value: boolean) => { visibilityTouched.current = true; setIsPublic(value); };
  const resetVisibility = () => {
    visibilityTouched.current = false;
    setIsPublic(latestPreferences.current.ready && latestPreferences.current.isPublic);
  };
  useEffect(() => {
    if (!visibilityTouched.current) setIsPublic(preferences.ready && preferences.isPublic);
  }, [inbox.ownerId, preferences.ready, preferences.isPublic]);
  const initializedPreferencesOwner = useRef<string | null>(null);
  useEffect(() => {
    if (preferences.ready && initializedPreferencesOwner.current !== inbox.ownerId) {
      initializedPreferencesOwner.current = inbox.ownerId;
      visibilityTouched.current = false;
      setIsPublic(preferences.isPublic); setSelectedLocation(preferences.location);
      setUrl(''); setNotes('');
    }
    if (!inbox.ownerId) { initializedPreferencesOwner.current = null; visibilityTouched.current = false; }
  }, [inbox.ownerId, preferences.ready, preferences.isPublic, preferences.location]);
  // Visibility here applies to this recipe only; the default lives in Settings → New recipes start as.
  const rememberImportSettings = (patch: { location?: string }) => {
    void preferences.update(patch).catch(() => Alert.alert('Could not save import settings', 'Your choice applies to this recipe. Please try again to keep it for your next import.'));
  };
  const restoreComposerPreferences = () => {
    const latest = latestPreferences.current;
    initializedPreferencesOwner.current = latest.ready ? captureOwner.current.ownerId : null;
    resetVisibility(); setSelectedLocation(latest.location);
  };
  const currentDraft = useRef({ url, notes, isPublic, selectedLocation, ownerId: inbox.ownerId });
  currentDraft.current = { url, notes, isPublic, selectedLocation, ownerId: inbox.ownerId };
  const [isChecking, setIsChecking] = useState(false);
  const imageImportInFlight = useRef(false);
  const [isOcrExtracting, setIsOcrExtracting] = useState(false);
  const [ocrProgress, setOcrProgress] = useState('');
  const [extractingAsWebsite, setExtractingAsWebsite] = useState(false); // Track extraction type to prevent flicker
  const [isSavingSourceDraft, setIsSavingSourceDraft] = useState(false);
  const [selectedImages, setSelectedImages] = useState<RecipeImageUpload[]>([]); // Multi-image support
  const [showImageGallery, setShowImageGallery] = useState(false);
  const galleryBar = useScreenBar(showImageGallery && selectedImages.length > 0 && !isOcrExtracting);
  const pillRoom = useTimerPillRoom();
  const [selectedInboxId, setSelectedInboxId] = useState<string | null>(null);
  useEffect(() => {
    imageImportInFlight.current = false;
    setIsOcrExtracting(false); setOcrProgress('');
    setSelectedImages([]); setShowImageGallery(false); setSelectedInboxId(null);
  }, [inbox.ownerId]);
  const manualDraft = usePrivateRecipeDraft<{ title?: string } | null>(isSignedIn ? inbox.ownerId : null, 'manual', null, false, () => {});
  const manualDraftTitle = typeof manualDraft.available?.title === 'string' ? manualDraft.available.title.trim() : '';
  const manualDraftLabel = manualDraftTitle ? `Continue: ${manualDraftTitle}` : 'Continue your recipe';
  const scanDraft = usePrivateRecipeDraft(inbox.ownerId, 'scan', { selectedImages, isPublic, selectedLocation, selectedInboxId }, selectedImages.length > 0, saved => {
    setSelectedImages(saved.selectedImages); chooseVisibility(saved.isPublic); setSelectedLocation(saved.selectedLocation);
    setSelectedInboxId(saved.selectedInboxId); setShowImageGallery(true);
  });
  const recoveryDraft = usePrivateRecipeDraft<any>(inbox.ownerId, 'recovery', null, false, saved => {
    if (!saved?.recipe || !saved.captureId) return;
    const savedRecipe = saved.request ? { ...saved.recipe, extracted: saved.request.extracted, source_type: saved.request.source_type, is_public: saved.request.is_public } : saved.recipe;
    router.push(saved.failure && saved.failure.kind !== 'invalid' ? {
      pathname: '/ocr-review', params: { recipe: JSON.stringify(savedRecipe.extracted), captureId: saved.captureId,
        originalPages: JSON.stringify(saved.request?.original_pages || saved.originalPages || []), captureOwnerId: inbox.ownerId!, sourceType: savedRecipe.source_type, isPublic: savedRecipe.is_public ? 'true' : 'false',
        saveFailed: 'true', saveErrorKind: saved.failure.kind, saveErrorMessage: saved.failure.message, savedRecipeId: saved.failure.savedRecipeId || '' },
    } : { pathname: '/edit-capture', params: { initialData: JSON.stringify(savedRecipe.extracted), captureId: saved.captureId,
      originalPages: JSON.stringify(saved.request?.original_pages || saved.originalPages || []), captureOwnerId: inbox.ownerId!, captureSource: savedRecipe.source_type, isPublic: savedRecipe.is_public ? 'true' : 'false', resumeDraft: 'true' } });
  });
  const [pendingShares, setPendingShares] = useState(0);
  const [isOpeningNextShare, setIsOpeningNextShare] = useState(false);
  const openingNextShare = useRef(false);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !ShareIntentModule) return;
    const subscription = ShareIntentModule.addListener('onQueueChange', ({ pendingCount }) => {
      setPendingShares(pendingCount);
      openingNextShare.current = false;
      setIsOpeningNextShare(false);
    });
    return () => subscription.remove();
  }, []);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'ios') return;
    // The incoming share is acknowledged as this screen opens. Check after
    // that acknowledgement so the count reflects only later captures.
    const timer = setTimeout(() => {
      void ShareIntentModule?.getPendingShareCount().then(setPendingShares);
    }, 400);
    return () => clearTimeout(timer);
  }, []));

  const { data: locationsData } = useLocations();
  const extraction = useAsyncExtraction();
  // A finished import has nothing more to say unless something needs a look.
  const hasImportDetails = !extraction.isComplete || Boolean(extraction.lowConfidence && extraction.confidenceWarning);
  const completedRecipe = useRecipe(extraction.recipeId || '', Boolean(isSignedIn && extraction.isComplete && extraction.recipeId));
  const importStatus = getImportStatusPresentation(extraction, completedRecipe.data);
  // Imports save public by default, so the Saved message offers one tap back to private.
  const makePrivate = useToggleRecipeSharing();
  const handleMakePrivate = () => {
    if (!extraction.recipeId) return;
    makePrivate.mutate({ id: extraction.recipeId, isPublic: false }, {
      onSuccess: () => showToast({ message: 'Recipe is private. Only you can open it.', tone: 'success' }),
      onError: () => Alert.alert('Couldn’t make it private', 'Please check your connection and try again.'),
    });
  };
  useEffect(() => { setShowProgressDetails(false); }, [extraction.jobId]);
  const recentImports = useExtractionJobs('extract', Boolean(isSignedIn));
  const signInToImport = () => router.push(entry === 'scan' || entry === 'photos'
    ? { pathname: '/(auth)/sign-in', params: { entry } } : '/(auth)/sign-in');
  const checkDuplicate = useCheckDuplicate();
  const saveCapturedRecipe = useSaveCapturedRecipe();
  const { requestPublishing, isCheckingDisclosure, didChoosePrivate } = usePublishingDisclosure();

  // Route receipt IDs and a session registry survive auth-driven remounts.
  const currentLegacyRoute = useRef({ sharedUrl, sharedReceiptId });
  currentLegacyRoute.current = { sharedUrl, sharedReceiptId };
  const [legacyShareRetryVersion, setLegacyShareRetryVersion] = useState(0);
  useEffect(() => {
    if (!sharedUrl) { legacyShareReceipts.clearRoute(); return; }
    let cancelled = false;
    try {
      const ownerId = isAuthLoaded && isSignedIn ? inbox.ownerId : null;
      const receipt = legacyShareReceipts.receive(sharedUrl, sharedReceiptId, ownerId);
      // Publish the ID before the first awaited storage operation. The session
      // registry covers an auth remount even before router updates are rendered.
      if (!sharedReceiptId) router.setParams({ sharedReceiptId: receipt.id });
      void legacyShareReceipts.persist(receipt, importInbox).then(() => {
        if (!cancelled && captureOwner.current.mounted && legacyShareReceipts.isCurrent(receipt) &&
            currentLegacyRoute.current.sharedUrl === receipt.url) {
          router.setParams({ sharedUrl: undefined, sharedReceiptId: undefined });
        }
      }).catch((error: Error) => {
        if (!cancelled && captureOwner.current.mounted && legacyShareReceipts.isCurrent(receipt)) {
          Alert.alert('Couldn’t save import', error.message, [{ text: 'Retry', onPress: () => {
            if (captureOwner.current.mounted && legacyShareReceipts.isCurrent(receipt)) setLegacyShareRetryVersion((version) => version + 1);
          } }, { text: 'Later', style: 'cancel' }]);
        }
      });
    } catch (error) {
      Alert.alert('Couldn’t save import', error instanceof Error ? error.message : 'Please share this link again.');
    }
    return () => { cancelled = true; };
  }, [router, sharedUrl, sharedReceiptId, inbox.ownerId, isAuthLoaded, isSignedIn, legacyShareRetryVersion]);

  const openCapturedEntry = async (entry: ImportInboxEntry) => {
    if (!inbox.ownerId) {
      if (!isSignedIn) router.push('/(auth)/sign-in');
      return;
    }
    const owner = inbox.ownerId;
    if (entry.submissionClaimed || entry.state === 'submitting') {
      if (!(extraction.canRetryStart && extraction.requestKey === `share:${entry.id}`)) {
        await extraction.recoverImport(entry);
      }
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== owner) return;
      await extraction.retryPendingStart();
      return;
    }
    let request = entry.request;
    let publicConfirmed = false;
    if (entry.capture.kind === 'url' && request?.is_public) {
      const allowed = await requestPublishing(undefined, { agreementOnly: true });
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== owner) return;
      if (!allowed && !didChoosePrivate()) return;
      publicConfirmed = allowed;
      request = { ...request, is_public: allowed };
    }
    await importInbox.claim(entry.id, owner, request, { publicConfirmed, expected: entry });
    if (!captureOwner.current.mounted || captureOwner.current.ownerId !== owner) return;
    if (entry.capture.kind === 'url') return;
    if (entry.capture.kind === 'text') {
      router.push({ pathname: '/paste-recipe', params: { inboxCaptureId: entry.id } });
    } else {
      initializedPreferencesOwner.current = owner;
      setSelectedInboxId(entry.id);
      chooseVisibility(entry.preferences?.isPublic ?? false);
      setSelectedLocation(entry.preferences?.location || 'Guam');
      const captureToken = stagePendingShareCapture(entry.capture, owner);
      router.setParams({ captureToken });
    }
  };

  const [isFocused, setIsFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setIsFocused(true);
    return () => setIsFocused(false);
  }, []));

  // Image/text intake is a user-reviewed flow. Keep the persisted record until
  // the user explicitly opens it; URL captures auto-submit independently. The
  // exception is a public link the share card sent here for the publishing
  // agreement: Open Håfa was that explicit action, so ask right away
  // instead of leaving it behind a Finish tap.
  const openedInboxCapture = useRef<string | null>(null);
  // Waiting on the publishing agreement, which is not a failure.
  const needsPublicReview = (item: ImportInboxEntry) => Boolean(inbox.ownerId) && item.ownerId === inbox.ownerId &&
    item.capture.kind === 'url' && Boolean(item.request?.is_public) && !item.publicConfirmed && !item.submissionClaimed;
  const awaitsPublicReview = (item: ImportInboxEntry) => item.state === 'waiting' && needsPublicReview(item);
  useEffect(() => {
    if (!inboxCaptureId || !inbox.hydrated || !isAuthLoaded || (isSignedIn && !inbox.ownerId) || !isFocused) return;
    const captured = inbox.entries.find((item) => item.id === inboxCaptureId);
    // Another import owns the screen; leave this one on its row rather than
    // interrupting whatever the person is looking at when that import ends.
    const busy = extraction.isExtracting || extraction.canRetryStart;
    // The inbox processor parks it as waiting; opening it earlier would race that write.
    if (!busy && captured?.state === 'ready' && needsPublicReview(captured)) return;
    router.setParams({ inboxCaptureId: undefined });
    if (busy || !captured || !awaitsPublicReview(captured) || openedInboxCapture.current === captured.id) return;
    openedInboxCapture.current = captured.id;
    void openCapturedEntry(captured).catch((error: Error) => Alert.alert('Couldn’t open import', error.message));
  }, [inboxCaptureId, inbox.entries, inbox.ownerId, inbox.hydrated, isAuthLoaded, isSignedIn, isFocused,
    extraction.isExtracting, extraction.canRetryStart, router]);

  // Shared images stay in memory only until this screen consumes the route token.
  useEffect(() => {
    if (!captureToken) return;
    const capture = consumePendingShareCapture(captureToken);
    router.setParams({ captureToken: undefined });
    if (capture?.kind !== 'images') return;

    setSelectedImages(capture.images.map((image, index) => {
      const extension = image.mimeType.split('/')[1].replace('jpeg', 'jpg');
      return {
        uri: image.uri,
        mimeType: image.mimeType,
        fileName: `shared-recipe-${index + 1}.${extension}`,
      };
    }));
    setShowImageGallery(true);
  }, [captureToken, router]);

  // Handle photo selection/capture for OCR
  const handleScanRecipe = async () => {
    Alert.alert(
      'Import recipe images',
      'Håfa keeps your original pages privately so you can check them later. You can remove them anytime.\n\nTake a photo or choose up to 10 screenshots, recipe cards, or cookbook pages.',
      [
        {
          text: 'Take photo',
          onPress: () => pickImage('camera'),
        },
        {
          text: 'Choose screenshots or photos',
          onPress: () => pickImage('library'),
        },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  };

  const pickImage = async (source: 'camera' | 'library') => {
    const imageOwner = inbox.ownerId;
    if (!imageOwner || !latestPreferences.current.ready || !scanDraft.ready || !recoveryDraft.ready) return;
    if (scanDraft.available) {
      Alert.alert('Finish or delete your previous scan', 'Use Resume draft or Delete draft below before you choose new pages.');
      return;
    }
    const lease = privateRecipeDrafts.lease(imageOwner);
    if (await privateRecipeDrafts.read(lease, 'recovery')) {
      Alert.alert('Finish or delete your previous scan', 'Use Resume draft or Delete draft below before you choose new pages.');
      return;
    }
    const guard = () => {
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== imageOwner) throw new CaptureAccountChangedError();
      privateRecipeDrafts.assert(lease);
    };
    try {
      // Request permission
      if (source === 'camera') {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== 'granted') {
          askForAccess('camera');
          return;
        }
      }
      // The system photo picker grants access to selected images without broad library permission.

      // Launch picker - allow multiple for library, single for camera
      // Note: allowsEditing removed to capture full image (no cropping)
      // Quality increased to 0.95 for better OCR accuracy
      guard();
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync({
            mediaTypes: ['images'],
            quality: 0.95, // High quality for OCR
          })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: true, // Enable multi-select for gallery
            selectionLimit: 10,
            quality: 0.95, // High quality for OCR
          });

      if (!result.canceled && result.assets.length > 0) {
        guard();
        const newImages = await Promise.all(result.assets.map(async (asset) => ({ uri: await preserveDraftImage(lease, asset.uri, guard) })));
        guard();
        if (captureOwner.current.ownerId !== imageOwner) return;
        const allImages = [...selectedImages, ...newImages].slice(0, 10); // Max 10 images
        setSelectedImages(allImages);
        setShowImageGallery(true);
      }
    } catch {
      // User-facing alert is sufficient
      Alert.alert('Couldn’t add that photo', 'Please try again.');
    }
  };

  const openedEntry = useRef<string | null>(null);
  useEffect(() => {
    if (entry !== 'scan' && entry !== 'photos') { openedEntry.current = null; return; }
    if (Platform.OS === 'web' || !isAuthLoaded || !isSignedIn || !inbox.ownerId || !preferences.ready || !scanDraft.ready || !recoveryDraft.ready || openedEntry.current === entry) return;
    openedEntry.current = entry;
    router.setParams({ entry: undefined });
    void pickImage(entry === 'scan' ? 'camera' : 'library');
  }, [entry, isAuthLoaded, isSignedIn, inbox.ownerId, preferences.ready, scanDraft.ready, recoveryDraft.ready]);


  const moveImage = (index: number, direction: -1 | 1) => setSelectedImages((pages) => {
    const next = index + direction;
    if (next < 0 || next >= pages.length) return pages;
    const ordered = [...pages];
    [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
    return ordered;
  });
  const removeImage = (index: number) => {
    setSelectedImages(prev => prev.filter((_, i) => i !== index));
  };

  const clearImages = () => {
    Alert.alert('Delete this draft?', 'The pages you chose are deleted for good.', [
      { text: 'Keep draft', style: 'cancel', onPress: () => { void scanDraft.flush().then(() => { scanDraft.pause(); setShowImageGallery(false); }); } },
      { text: 'Delete draft', style: 'destructive', onPress: () => { void scanDraft.finish().then(() => { setSelectedImages([]); setShowImageGallery(false); setSelectedInboxId(null); restoreComposerPreferences(); }); } },
    ]);

  };

  const extractFromImages = async () => {
    if (recoveryDraft.available) { Alert.alert('Finish your saved draft', 'Resume or delete the recipe draft before starting another scan.'); return; }
    if (!scanDraft.ready || scanDraft.available || selectedImages.length === 0 || imageImportInFlight.current || isCheckingDisclosure) return;
    const originalOwner = inbox.ownerId;
    if (!originalOwner) { Alert.alert('Sign in to import', 'Please sign in and wait for your recipe library to load.'); return; }
    const guardOwner = () => {
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) throw new CaptureAccountChangedError();
    };
    imageImportInFlight.current = true;
    let requestedPublic = isPublic;
    if (requestedPublic) {
      const allowed = await requestPublishing(formatPublishDisclosure(OCR_PUBLISH_DISCLOSURE), { agreementOnly: true });
      if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;
      if (!allowed) {
        if (!didChoosePrivate()) { imageImportInFlight.current = false; return; }
        requestedPublic = false;
        setIsPublic(false);
      }
    }
    if (!captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;

    setIsOcrExtracting(true);
    setShowImageGallery(false);

    const imageCount = selectedImages.length;
    setOcrProgress(`Analyzing ${imageCount} image${imageCount > 1 ? 's' : ''}...`);

    try {
      setOcrProgress(`Reading your recipe…`);

      guardOwner();
      await scanDraft.flush();
      guardOwner();
      // Use single or multi-image API based on count
      const result = imageCount === 1
        ? await api.extractRecipeFromImage(selectedImages[0], selectedLocation)
        : await api.extractRecipeFromMultipleImages(selectedImages, selectedLocation);

      guardOwner();
      if (result.success && result.recipe) {
        setOcrProgress('Saving recipe...');
        const destination = await saveCaptureOrRecover({
          extracted: result.recipe,
          source_type: 'photo',
          original_pages: selectedImages,
          is_public: requestedPublic,
          capture_id: selectedInboxId ?? undefined,
          expected_owner_id: originalOwner, requestGuard: guardOwner,
        }, selectedLocation, saveCapturedRecipe.mutateAsync);
        guardOwner();
        if (selectedInboxId && typeof destination === 'string') {
          await importInbox.patch(selectedInboxId, { state: 'accepted', recipeId: destination.split('/').pop() });
          guardOwner();
          setSelectedInboxId(null);
        }
        guardOwner();
        if (typeof destination === 'string') await scanDraft.finish();
        guardOwner();
        setSelectedImages([]);
        restoreComposerPreferences();
        router.push(destination);
      } else {
        const failure = getImageImportFailurePresentation(result);
        Alert.alert(failure.title, failure.message, failure.offersManualEntry
          ? [
              {
                text: 'Use image & enter manually',
                onPress: () => {
                  try { guardOwner(); } catch { return; }
                  router.push({ pathname: '/edit-capture', params: {
                    initialData: JSON.stringify({ title: '', components: [{ name: 'Main', ingredients: [], steps: [] }] }),
                    captureId: selectedInboxId ?? Crypto.randomUUID(), captureOwnerId: originalOwner,
                    captureSource: 'photo', isPublic: 'false', originalPages: JSON.stringify(selectedImages),
                  } });
                },
              },
              { text: 'Review images', style: 'cancel' },
            ]
          : [{ text: 'OK' }]);
        setShowImageGallery(true); // Show gallery again to retry
      }
    } catch (error: any) {
      if (error instanceof CaptureAccountChangedError || !captureOwner.current.mounted || captureOwner.current.ownerId !== originalOwner) return;
      // User-facing alert is sufficient
      Alert.alert(
        'Couldn’t import this recipe',
        error.message || 'Something went wrong. Please try again.'
      );
      setShowImageGallery(true); // Show gallery again to retry
    } finally {
      if (captureOwner.current.ownerId === originalOwner) imageImportInFlight.current = false;
      if (captureOwner.current.mounted && captureOwner.current.ownerId === originalOwner) {
        setIsOcrExtracting(false);
        setOcrProgress('');
      }
    }
  };

  const clearCompletedExtraction = async () => {
    await extraction.reset();
    setExtractingAsWebsite(false);
  };

  const handleReviewCompletedRecipe = async () => {
    if (!extraction.recipeId) return;
    const recipeId = extraction.recipeId;
    await clearCompletedExtraction();
    router.push(`/recipe/${recipeId}`);
  };

  // Proceed with extraction (called after duplicate check or when user chooses "Extract Anyway")
  const proceedWithExtraction = async (importUrl: string) => {
    const draft = { url, notes, isPublic, selectedLocation, ownerId: inbox.ownerId };
    if (currentDraft.current.ownerId !== draft.ownerId) return;
    let requestedPublic = draft.isPublic;
    if (requestedPublic) {
      const approved = await requestPublishing(undefined, { agreementOnly: true });
      if (JSON.stringify(currentDraft.current) !== JSON.stringify(draft)) return;
      if (!approved) {
        if (!didChoosePrivate()) return;
        requestedPublic = false;
        setIsPublic(false);
      }
    }

    try {
      // Determine extraction type BEFORE starting (to prevent UI flicker)
      const trimmedUrl = importUrl.toLowerCase();
      const isWebsiteUrl = !trimmedUrl.includes('tiktok.com') &&
                           !trimmedUrl.includes('youtube.com') &&
                           !trimmedUrl.includes('youtu.be') &&
                           !trimmedUrl.includes('instagram.com');
      setExtractingAsWebsite(isWebsiteUrl);

      if (!inbox.ownerId) throw new Error('Please wait while we verify your recipe library.');
      if (currentDraft.current.ownerId !== draft.ownerId) throw new Error('Your account changed. Please try importing again.');
      await importInbox.add({
        id: Crypto.randomUUID(), ownerId: inbox.ownerId,
        capture: { kind: 'url', url: importUrl }, createdAt: Date.now(), state: 'ready',
        publicConfirmed: requestedPublic,
        request: { url: importUrl, location: draft.selectedLocation, notes: draft.notes.trim(), is_public: requestedPublic },
      });
      captureUsageAction('recipe_url_import_queued');
      if (JSON.stringify({ ...currentDraft.current, isPublic: draft.isPublic }) === JSON.stringify(draft)) {
        setUrl('');
        setNotes('');
        resetVisibility();
      }

    } catch (error: any) {
      Alert.alert(
        'Couldn’t import this recipe',
        error.message || 'Something went wrong. Please try again.'
      );
    }
  };

  const handleExtract = async () => {
    const link = recipeLinkFrom(url);
    if (!link) {
      Alert.alert('That doesn’t look like a link', 'Paste a link from TikTok, Instagram, YouTube or a recipe website.');
      return;
    }

    try {
      setIsChecking(true);

      // Check for duplicate first (both user's own and public recipes)
      const duplicate = await checkDuplicate.mutateAsync(link);

      if (duplicate.exists && duplicate.recipe_id) {
        setIsChecking(false);

        if (duplicate.owned_by_user) {
          // User already has this recipe
          Alert.alert(
            'Recipe already saved',
            `You already have "${duplicate.title}" in your recipes.`,
            [
              { text: 'View recipe', onPress: () => router.push(`/recipe/${duplicate.recipe_id}`) },
              { text: 'Cancel', style: 'cancel' },
            ]
          );
        } else {
          // Someone else has already extracted this (public recipe)
          Alert.alert(
            'Already in Håfa',
            `"${duplicate.title}" is already in Discover. You can open it now instead of importing it again.`,
            [
              {
                text: 'View recipe',
                onPress: () => router.push(`/recipe/${duplicate.recipe_id}`),
                style: 'default',
              },
              {
                text: 'Import anyway',
                onPress: () => proceedWithExtraction(link),
                style: 'destructive',
              },
              { text: 'Cancel', style: 'cancel' },
            ]
          );
        }
        return;
      }

      setIsChecking(false);
      await proceedWithExtraction(link);

    } catch (error: any) {
      setIsChecking(false);
      Alert.alert(
        'Couldn’t import this recipe',
        error.message || 'Something went wrong. Please try again.'
      );
    }
  };

  const handleCancel = (job?: JobStatus) => {
    const targetId = job?.id ?? extraction.jobId;
    const originalOwner = inbox.ownerId;
    if (!targetId) return;
    const remove = job ? job.status === 'failed' || job.status === 'expired' : extraction.isFailed;
    const label = remove ? 'Remove unfinished import' : 'Cancel import';
    Alert.alert(
      `${label}?`,
      remove ? 'Remove this attempt from Unfinished imports? Any saved recipes will stay in your library.'
        : 'Stop this import? Any recipes already saved will stay in your library.',
      [
        { text: 'Keep import', style: 'cancel' },
        { text: label, style: 'destructive', onPress: async () => {
          if (captureOwner.current.ownerId !== originalOwner) return;
          try {
            await extraction.cancel(targetId);
            if (captureOwner.current.ownerId === originalOwner && targetId === extraction.jobId) setExtractingAsWebsite(false);
          } catch (error: any) {
            if (captureOwner.current.ownerId !== originalOwner) return;
            Alert.alert('Couldn’t remove import', error?.message || 'We could not reach the server. This import is still here so you can try again.');
          }
        } },
      ],
    );
  };

  const handleRetry = async () => {
    if (!inbox.ownerId || !extraction.sourceUrl || extraction.jobKind !== 'extract') return;
    await importInbox.add({
      id: Crypto.randomUUID(), ownerId: inbox.ownerId, createdAt: Date.now(), state: 'ready',
      capture: { kind: 'url', url: extraction.sourceUrl },
      request: { url: extraction.sourceUrl, location: extraction.sourceLocation || 'Guam',
        notes: extraction.sourceNotes, is_public: extraction.requestedIsPublic },
    });
  };

  /** Recover a failed import as a private, editable source-only recipe. */
  const handleKeepSourceDraft = async () => {
    if (isSavingSourceDraft) return;
    setIsSavingSourceDraft(true);
    try {
      const recipeId = await extraction.saveSourceDraft();
      await extraction.reset();
      setExtractingAsWebsite(false);
      router.push(`/recipe/${recipeId}`);
    } catch (error: any) {
      Alert.alert('Couldn’t save draft', error?.message || 'Please try again.');
    } finally {
      setIsSavingSourceDraft(false);
    }
  };

  const isLoading = isChecking || isOcrExtracting || isSavingSourceDraft;
  const isPreparingImports = Boolean(isSignedIn && extraction.isPreparing);

  // Show OCR progress UI
  if (isOcrExtracting) {
    return (
      <RNView style={[styles.container, { backgroundColor: colors.background }]}>
        <RNView style={styles.ocrProgressContainer}>
          <RNView style={[styles.ocrProgressCard, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}>
            <Ionicons name="scan" size={48} color={colors.actionText} />
            <Text style={[styles.ocrProgressTitle, { color: colors.text }]}>
              Scanning recipe
            </Text>
            <Text style={[styles.ocrProgressMessage, { color: colors.textSecondary }]}>
              {ocrProgress}
            </Text>
            <ActivityIndicator size="large" color={colors.actionText} style={styles.ocrSpinner} />
            <Text style={[styles.ocrProgressHint, { color: colors.textMuted }]}>
              {selectedImages.length > 1
                ? `Processing ${selectedImages.length} photos may take longer…`
                : 'This usually takes 10 to 30 seconds.'}
            </Text>
          </RNView>
        </RNView>
      </RNView>
    );
  }

  // Show image gallery UI when images are selected
  if (showImageGallery && selectedImages.length > 0) {
    return (
      <RNView style={[styles.container, { backgroundColor: colors.background }]}>
        <RNView style={styles.galleryContainer}>
          {/* Header */}
          <RNView style={styles.galleryHeader}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={clearImages} style={styles.galleryBackButton}>
              <Ionicons name="arrow-back" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={[styles.galleryTitle, { color: colors.text }]}>
              {selectedImages.length} {selectedImages.length === 1 ? 'image' : 'images'} selected
            </Text>
            <RNView style={{ width: 40 }} />
          </RNView>

          {/* Image Grid */}
          <ScrollView
            contentContainerStyle={styles.galleryGrid}
            showsVerticalScrollIndicator={false}
          >
            {selectedImages.map((image, index) => (
              <RNView key={image.uri} style={{ width: fontScale >= 1.3 ? '100%' : '45%', minWidth: 140, flexGrow: 1 }}>
              <RNView style={[styles.galleryImageContainer, { width: '100%' }]}>
                <Image source={{ uri: image.uri }} style={styles.galleryImage} />
                <IconButton
                  icon="close-circle"
                  accessibilityLabel={`Remove page ${index + 1}`}
                  onPress={() => removeImage(index)}
                  color={colors.text}
                  style={[styles.galleryRemoveButton, { backgroundColor: colors.backgroundElevated }]}
                />
                <RNView style={[styles.galleryImageNumber, { backgroundColor: colors.tint }]}>
                  <Text style={[styles.galleryImageNumberText, { color: colors.onTint }]}>{index + 1}</Text>
                </RNView>
              </RNView>
              <RNView style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <IconButton icon="arrow-back" accessibilityLabel={`Move page ${index + 1} earlier`} disabled={index === 0} onPress={() => moveImage(index, -1)} />
                <IconButton icon="arrow-forward" accessibilityLabel={`Move page ${index + 1} later`} disabled={index === selectedImages.length - 1} onPress={() => moveImage(index, 1)} />
              </RNView>
              </RNView>
            ))}

            {/* Add More Button */}
            {selectedImages.length < 10 && (
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.galleryAddButton, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}
                onPress={handleScanRecipe}
              >
                <Ionicons name="add" size={32} color={colors.actionText} />
                <Text style={[styles.galleryAddText, { color: colors.textMuted }]}>Add page</Text>
              </TouchableOpacity>
            )}
          </ScrollView>

          {/* Info Text */}
          <Text style={[styles.galleryHint, { color: colors.textMuted }]}>
            {selectedImages.length === 1
              ? 'Add more screenshots or pages for a complete recipe. Original pages are kept privately with your recipe.'
              : `${selectedImages.length} images will be combined in this order. Original pages are kept privately with your recipe.`}
          </Text>

          <RecipeDraftNotice draft={scanDraft} />
          <RecipeDraftNotice draft={recoveryDraft} />
          <Text>Håfa keeps your original pages privately so you can check them later. You can remove them anytime.</Text>
          <RecipeVisibilitySelector
            compact
            value={isPublic ? 'public' : 'private'}
            onChange={(value) => chooseVisibility(value === 'public')}
            disabled={!isSignedIn || !preferences.ready || isLoading || isCheckingDisclosure}
          />

          {/* The cook timer pill goes in this gap, never over the choice above it. */}
          <RNView onLayout={galleryBar.onLayout} style={[styles.galleryBottomBar, { marginTop: pillRoom, backgroundColor: colors.background, borderTopColor: colors.border }]}>
            <Button title={`Import recipe from ${selectedImages.length} ${selectedImages.length === 1 ? 'image' : 'images'}`}
              onPress={extractFromImages} disabled={!isSignedIn || !preferences.ready || isLoading || isCheckingDisclosure} size="lg" />
          </RNView>
        </RNView>
      </RNView>
    );
  }

  const captures = [...(pendingShares > 0 ? [{ id: 'native-waiting', createdAt: 0, content: <RNView style={[styles.pendingShareNotice, { borderColor: colors.border }]}>
    <Text style={{ color: colors.text }}>{pendingShares} shared {pendingShares === 1 ? 'recipe' : 'recipes'} waiting to sync</Text>
    <TouchableOpacity disabled={isOpeningNextShare} onPress={() => {
      if (!ShareIntentModule || openingNextShare.current) return;
      openingNextShare.current = true;
      setIsOpeningNextShare(true);
      void Promise.resolve(ShareIntentModule.getShareIntent('')).catch(() => {
        openingNextShare.current = false;
        setIsOpeningNextShare(false);
      });
    }} accessibilityRole="button" accessibilityLabel="Open next shared recipe">
      <Text style={{ color: colors.actionText }}>Open next</Text>
    </TouchableOpacity>
  </RNView> }] : []), ...inbox.entries.filter((entry) => !entry.jobId || !recentImports.data?.some((job) => job.id === entry.jobId) && entry.jobId !== extraction.jobId).map((entry) => ({
      id: entry.id, createdAt: entry.createdAt, content: <RNView key={entry.id} style={styles.inboxRow}>
      <RNView style={{ flex: 1 }}>
        <Text style={{ color: colors.text }} numberOfLines={1}>{entry.capture.kind === 'url' ? entry.capture.url : entry.capture.kind === 'text' ? 'Shared recipe text' : `${entry.capture.images.length} recipe images`}</Text>
        <Text style={[styles.hint, { color: entry.error && !awaitsPublicReview(entry) ? colors.error : colors.textMuted }]}>
          {awaitsPublicReview(entry) ? 'Waiting · Tap Finish to agree to publishing' : entry.error ? `Needs help · ${entry.error}` : (entry.ownerId === null ? (!isSignedIn ? 'Sign in to finish importing' : inbox.ownerId ? 'Tap Finish to import it into your library' : 'Getting your account ready…') : entry.state === 'submitting' ? 'Importing…' : entry.state === 'ready' ? 'Waiting · starts after the current import' : 'Waiting · Ready to review')}
        </Text>
      </RNView>
      {(entry.state === 'waiting' || entry.state === 'error' || entry.state === 'submitting' || entry.submissionClaimed || entry.ownerId === null) && <TouchableOpacity disabled={extraction.isExtracting || Boolean(isSignedIn && !inbox.ownerId)} onPress={() => {
        void (extraction.canRetryStart && extraction.requestKey === `share:${entry.id}` ? extraction.retryPendingStart() : openCapturedEntry(entry)).catch((error: Error) => Alert.alert('Couldn’t open import', error.message));
      }} accessibilityRole="button" accessibilityLabel="Finish shared import"><Text style={{ color: colors.actionText }}>{entry.submissionClaimed || entry.state === 'submitting' || extraction.canRetryStart && extraction.requestKey === `share:${entry.id}` ? 'Reconnect' : entry.state === 'error' ? 'Retry' : 'Finish'}</Text></TouchableOpacity>}
      {entry.state !== 'submitting' && !entry.submissionClaimed && !(extraction.canRetryStart && extraction.requestKey === `share:${entry.id}`) && <TouchableOpacity onPress={() => { if (captureOwner.current.ownerId !== inbox.ownerId) return; void importInbox.removeWaiting(entry.id, entry.ownerId === null ? null : inbox.ownerId).catch((error: Error) => Alert.alert('Couldn’t remove import', error.message)); }} accessibilityRole="button" accessibilityLabel="Remove waiting import"><Ionicons name="close" size={18} color={colors.textMuted} /></TouchableOpacity>}
    </RNView>,
    }))];
  // The Library's chips open on what was already unfinished. Anything newer starts below, so it never pushes the page under a tap.
  // An import that has had the card under the button goes to the lower list afterwards, as when a failed one is retried.
  if (extraction.jobId) shownAsCurrent.current.add(extraction.jobId);
  const captureFirst = (createdAt: number) => show === 'imports' && createdAt <= openedAt;
  const jobFirst = (job: JobStatus) => show === 'imports' && isUnfinishedImport(job) && !shownAsCurrent.current.has(job.id);
  const importList = (first: boolean) => <ImportActivityCard title={first ? 'Unfinished imports' : 'Imports'}
    jobs={isSignedIn ? (recentImports.data || []).filter(job => jobFirst(job) === first) : []}
    excludeJobId={extraction.jobId}
    captures={captures.filter(capture => captureFirst(capture.createdAt) === first)}
    active={null}
    onOpenRecipe={(job) => { if (job.recipe_id) router.push(`/recipe/${job.recipe_id}`); }}
    onRestore={extraction.restoreJob} onCancel={handleCancel} />;

  return (
    <RNView style={[styles.container, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={insets.top + 64}>
        <ScrollView ref={importScroll} contentContainerStyle={[styles.scrollContent, { paddingBottom: spacing.md + (pillRoom && pillRoom + insets.bottom) }]}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!isSignedIn && <SignInBanner message="Sign in to import recipes" onSignIn={signInToImport} />}
          {importList(true)}
          <RNView onLayout={(event) => { composerTop.current = event.nativeEvent.layout.y; }}
            style={styles.linkComposer}>
            <RNView style={[styles.composerLabelRow, fontScale >= 1.3 && { flexDirection: 'column', alignItems: 'flex-start' }] }>
              <Text style={[styles.composerLabel, { color: colors.text }]}>Recipe link</Text>
              <TouchableOpacity style={styles.textAction} disabled={isLoading} accessibilityRole="button"
                accessibilityLabel="Paste recipe link" onPress={() => {
                  const draft = currentDraft.current;
                  void Clipboard.getStringAsync().then((value) => {
                    if (!captureOwner.current.mounted || currentDraft.current.ownerId !== draft.ownerId || currentDraft.current.url !== draft.url) return;
                    if (value.trim()) setUrl(value.trim());
                    else Alert.alert('Nothing to paste', 'Copy a recipe link first, then paste it here.');
                  }).catch(() => {
                    if (captureOwner.current.mounted && currentDraft.current.ownerId === draft.ownerId)
                      Alert.alert('Couldn’t paste', 'Try pasting directly into the recipe link field.');
                  });
                }}>
                <Ionicons name="clipboard-outline" size={16} color={colors.actionText} />
                <Text style={[styles.smallActionText, { color: colors.text }]}>Paste</Text>
              </TouchableOpacity>
            </RNView>
            <Input accessibilityLabel="Recipe link" value={url} onChangeText={setUrl}
              placeholder="Paste a recipe link" keyboardType="url" returnKeyType="done"
              autoCapitalize="none" autoCorrect={false} editable={!isLoading}
              onFocus={() => {
                linkFocused.current = true;
                if (Keyboard.isVisible()) importScroll.current?.scrollTo({ y: composerTop.current, animated: true });
              }}
              onBlur={() => { linkFocused.current = false; }} />
            <Text style={[styles.supportedSources, { color: colors.textMuted }]}>TikTok, Instagram, YouTube & recipe websites</Text>
            <TouchableOpacity style={styles.textAction} onPress={() => { Keyboard.dismiss(); setPanel('settings'); }}
              disabled={!preferences.ready || isLoading || isCheckingDisclosure} accessibilityRole="button" accessibilityLabel={`Cost estimates: ${selectedLocation}${notes.trim() ? '. Notes added' : ''}`}
              accessibilityHint="Opens cost estimate location and personal notes.">
              <Ionicons name="options-outline" size={16} color={colors.textSecondary} />
              <Text style={[styles.smallActionText, { color: colors.textSecondary }]}>Cost estimates: {selectedLocation}{notes.trim() ? ' · Notes added' : ''}</Text>
            </TouchableOpacity>
            <RecipeVisibilitySelector compact value={isPublic ? 'public' : 'private'}
              onChange={(value) => chooseVisibility(value === 'public')}
              disabled={!preferences.ready || isLoading || isCheckingDisclosure} />
            <Button title={!isSignedIn ? 'Sign in to import' : isPreparingImports ? 'Preparing imports...' : isChecking ? 'Checking...' : extraction.isExtracting ? 'Import another' : 'Import recipe'}
              onPress={!isSignedIn ? signInToImport : () => { Keyboard.dismiss(); return handleExtract(); }}
              disabled={Boolean(isSignedIn) && (!preferences.ready || isPreparingImports || isLoading || isCheckingDisclosure || !url.trim())}
              loading={isChecking} size="md" />
          </RNView>

          {(extraction.isExtracting || extraction.isComplete || extraction.isFailed) && (
            <Card noPadding style={styles.activeImportCard}>
              <RNView style={styles.compactProgress}>
                <RNView style={styles.pendingShareCopy}>
                  {extraction.isExtracting ? <ActivityIndicator color={colors.actionText} /> : <Ionicons
                    name={extraction.isFailed ? 'alert-circle-outline' : 'checkmark-circle-outline'} size={22} color={extraction.isFailed ? colors.error : colors.actionText} />}
                  <RNView style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: colors.text, fontFamily: fontFamily.semibold, fontWeight: '600' }} accessibilityRole="header">
                      {importStatus.title}
                      {extraction.sourceUrl ? ` · ${importSourceLabel(extraction.sourceUrl)}` : ''}
                    </Text>
                    <Text style={[styles.hint, { color: extraction.isFailed ? colors.textSecondary : colors.textMuted }]} numberOfLines={extraction.isFailed ? undefined : 2}>
                      {extraction.sourceUrl ? `${importSourceDetail(extraction.sourceUrl)} · ` : ''}{importStatus.description}
                    </Text>
                  </RNView>
                  {hasImportDetails && <TouchableOpacity style={styles.detailsAction} onPress={() => setShowProgressDetails(!showProgressDetails)} accessibilityRole="button" accessibilityLabel="Import details" accessibilityState={{ expanded: showProgressDetails }}>
                    <Ionicons name={showProgressDetails ? 'chevron-up' : 'chevron-down'} size={20} color={colors.actionText} />
                  </TouchableOpacity>}
                </RNView>
                {extraction.isExtracting && <RNView style={[styles.progressTrack, { backgroundColor: colors.hairline }]}
                  accessibilityRole="progressbar" accessibilityLabel="Recipe import progress"
                  accessibilityValue={{ min: 0, max: 100, now: importStatus.progress }}>
                  <RNView style={{ width: `${importStatus.progress}%`, height: 3, backgroundColor: colors.tint }} />
                </RNView>}

                {showProgressDetails && hasImportDetails && <ExtractionProgress
                  progress={extraction.progress}
                  currentStep={extraction.currentStep}
                  message={extraction.message}
                  elapsedTime={extraction.elapsedTime}
                  error={extraction.error}
                  terminalStatus={extraction.terminalStatus}
                  connectionNotice={extraction.connectionNotice}
                  isRetrying={extraction.isRetrying}
                  nextAttemptAt={extraction.nextAttemptAt}
                  attemptCount={extraction.attemptCount}
                  maxAttempts={extraction.maxAttempts}
                  isWebsite={extraction.sourceUrl ? extraction.isWebsiteExtraction : extractingAsWebsite}
                  lowConfidence={extraction.lowConfidence}
                  confidenceWarning={extraction.confidenceWarning}
                />}
                {extraction.isComplete && extraction.recipeId ? (
                  <RNView style={styles.statusActions}>
                    <Button
                      title="Open recipe"
                      onPress={handleReviewCompletedRecipe}
                      size="md"
                      style={styles.openRecipeAction}
                    />
                    {completedRecipe.data?.is_public && <TouchableOpacity style={styles.textAction} onPress={handleMakePrivate}
                      disabled={makePrivate.isPending} accessibilityRole="button" accessibilityLabel="Make this recipe private" accessibilityState={{ busy: makePrivate.isPending }}>
                      <StableLabel style={[styles.smallActionText, { color: colors.actionText }]} label={makePrivate.isPending ? 'Making private…' : 'Make private'}
                        states={['Make private', 'Making private…']} />
                    </TouchableOpacity>}
                    <TouchableOpacity style={styles.textAction} onPress={clearCompletedExtraction} accessibilityRole="button" accessibilityLabel="Dismiss saved import">
                      <Text style={[styles.smallActionText, { color: colors.textSecondary }]}>Dismiss</Text>
                    </TouchableOpacity>
                  </RNView>
                ) : extraction.isFailed ? (
                  <>
                    {extraction.canSaveDraft && (
                      <RNView style={styles.buttonRow}>
                        <Button
                          title="Keep source as draft"
                          onPress={handleKeepSourceDraft}
                          loading={isSavingSourceDraft}
                          disabled={isSavingSourceDraft}
                          size="md"
                        />
                      </RNView>
                    )}
                    <RNView style={styles.buttonRow}>
                      <Button
                        title={extraction.canRetryStart ? 'Reconnect' : 'Retry import'}
                        onPress={extraction.canRetryStart ? extraction.retryPendingStart : handleRetry}
                        disabled={isSavingSourceDraft}
                        variant={extraction.canSaveDraft ? 'secondary' : 'primary'}
                        size="md"
                      />
                    </RNView>
                    {extraction.jobId && !extraction.recipeId && !extraction.canRetryStart && <TouchableOpacity
                      style={styles.textAction} onPress={() => handleCancel()} disabled={isSavingSourceDraft}
                      accessibilityRole="button" accessibilityLabel="Remove unfinished import">
                      <Text style={[styles.smallActionText, { color: colors.textSecondary }]}>Remove unfinished import</Text>
                    </TouchableOpacity>}
                  </>
                ) : (
                  <RNView style={styles.statusActions}>
                    <Text style={[styles.hint, { color: colors.textMuted, flex: 1 }]}>You can leave Håfa while this imports.</Text>
                    <TouchableOpacity style={styles.textAction} onPress={() => handleCancel()} accessibilityRole="button" accessibilityLabel="Cancel import">
                      <Text style={[styles.smallActionText, { color: colors.textSecondary }]}>Cancel import</Text>
                    </TouchableOpacity>
                  </RNView>
                )}
              </RNView>
            </Card>
          )}

          {inbox.storageError && <Text style={{ color: colors.error }}>{inbox.storageError}</Text>}
          {preferences.error && <Text style={{ color: colors.error }}>{preferences.error}</Text>}

          {isSignedIn && Boolean(inbox.ownerId) && Boolean(manualDraft.available) && (
            <RNView style={[styles.alternateMethods, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={manualDraftLabel}
                onPress={() => router.push({ pathname: '/add-recipe', params: { isPublic: isPublic ? 'true' : 'false' } })}
                disabled={!preferences.ready || isLoading}
                activeOpacity={0.7}
                style={styles.alternateRow}
              >
                <Ionicons name="create-outline" size={21} color={colors.actionText} />
                <Text style={[styles.alternateTitle, { color: colors.text, fontFamily: fontFamily.semibold }]} maxFontSizeMultiplier={2.2}>
                  {manualDraftLabel}
                </Text>
                <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
              </TouchableOpacity>
            </RNView>
          )}

          {Platform.OS === 'web' && (entry === 'photos' || entry === 'scan') && <Button title={entry === 'photos' ? 'Choose photos' : 'Take photo'} onPress={() => { void pickImage(entry === 'scan' ? 'camera' : 'library'); }} disabled={!preferences.ready || !scanDraft.ready || !recoveryDraft.ready || !!scanDraft.available || !!recoveryDraft.available} />}
          <Text style={[styles.otherWaysLabel, { color: colors.text }]}>Other ways to add</Text>
          <RNView style={[styles.alternateMethods, { backgroundColor: colors.backgroundElevated, borderColor: colors.hairline }]}>
            {([
              { title: 'Paste recipe text', icon: 'clipboard-outline', onPress: () => router.push({ pathname: '/paste-recipe', params: { location: selectedLocation, isPublic: isPublic ? 'true' : 'false' } }) },
              { title: 'Scan photos or screenshots', icon: 'camera-outline', onPress: handleScanRecipe },
              { title: 'Write your own recipe', icon: 'create-outline', onPress: () => router.push({ pathname: '/add-recipe', params: { isPublic: isPublic ? 'true' : 'false' } }) },
            ] as const).map((method, index) => (
              <TouchableOpacity key={method.title} accessibilityRole="button" accessibilityLabel={method.title}
                onPress={method.onPress} disabled={!isSignedIn || !preferences.ready || isLoading} activeOpacity={0.7}
                style={[styles.alternateRow, index > 0 && { borderTopColor: colors.hairline, borderTopWidth: StyleSheet.hairlineWidth }]}>
                <Ionicons name={method.icon} size={21} color={colors.text} />
                {/* Cap below 2.2x so "screenshots" stays intact at AX5 instead of breaking mid-word. */}
                <Text maxFontSizeMultiplier={2.2} style={[styles.alternateTitle, { color: colors.text }]}>{method.title}</Text>
                <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
              </TouchableOpacity>
            ))}
          </RNView>
          <RecipeDraftNotice draft={scanDraft} />
          <RecipeDraftNotice draft={recoveryDraft} />
          {importList(false)}
          <RNView style={styles.helpActions}>
            <TouchableOpacity style={styles.textAction} onPress={() => { Keyboard.dismiss(); setPanel('help'); }}
              accessibilityRole="button" accessibilityLabel="Import help">
              <Ionicons name="help-circle-outline" size={18} color={colors.textMuted} />
              <Text style={[styles.smallActionText, { color: colors.textSecondary }]}>Import help</Text>
            </TouchableOpacity>
            {isSignedIn && <AskHafaPill onPress={() => { Keyboard.dismiss(); setHasOpenedChat(true); setShowChat(true); }} />}
          </RNView>
        </ScrollView>
      </KeyboardAvoidingView>
      <ImportSettingsPanel visible={panel === 'settings'} onClose={() => setPanel(null)}
        location={selectedLocation}
        locations={locationsData?.locations || []} onLocationChange={(value) => { setSelectedLocation(value); rememberImportSettings({ location: value }); }}
        notes={notes} onNotesChange={setNotes} disabled={!preferences.ready || isLoading || isCheckingDisclosure} />
      <ImportHelpPanel visible={panel === 'help'} onClose={() => setPanel(null)} onWebsiteSupport={handleWebsiteSupportPress} />
      {isSignedIn && hasOpenedChat && <RecipeChatModal isVisible={showChat} onClose={() => setShowChat(false)} />}
    </RNView>
  );
}

const styles = StyleSheet.create({
  // A flat form on the page (no card around the field): label row, field, sources, settings, visibility, Import.
  linkComposer: { marginBottom: spacing.lg, gap: spacing.sm },
  activeImportCard: { marginBottom: spacing.lg, overflow: 'hidden' },
  detailsAction: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  progressTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  statusActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  openRecipeAction: { flexGrow: 1 },
  composerLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  composerLabel: { fontSize: 20, lineHeight: 25, fontFamily: fontFamily.bold },
  textAction: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44, paddingHorizontal: spacing.xs },
  smallActionText: { flexShrink: 1, fontSize: fontSize.sm, fontFamily: fontFamily.medium, fontWeight: '500' },
  supportedSources: { fontSize: fontSize.xs, lineHeight: 18 },
  settingsSummary: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 56 },
  settingsCopy: { flex: 1 },
  settingsTitle: { fontSize: fontSize.sm, fontFamily: fontFamily.medium, fontWeight: '500' },
  otherWaysLabel: { fontSize: 15, lineHeight: 20, fontFamily: fontFamily.semibold, marginBottom: spacing.sm },
  alternateMethods: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', marginBottom: spacing.lg },
  alternateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, minHeight: 56 },
  alternateTitle: { flex: 1, fontSize: fontSize.md },
  helpActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm },
  // A row inside the Imports sheet, not a card of its own.
  compactProgress: { padding: spacing.md, gap: spacing.sm },
  inboxRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingHorizontal: 16, paddingVertical: 12 },
  pendingShareNotice: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  pendingShareCopy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    paddingHorizontal: layout.margin,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  importHeading: {
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  importTitle: {
    fontFamily: fontFamily.display,
    fontSize: fontSize.xxl,
    lineHeight: 34,
  },
  heroSubtitle: {
    fontSize: fontSize.md,
    lineHeight: 23,
  },
  label: {
    fontSize: fontSize.sm,
    fontFamily: fontFamily.semibold, fontWeight: '600',
    marginBottom: spacing.sm,
  },
  hint: {
    fontSize: fontSize.xs,
    lineHeight: 18,
  },
  buttonRow: {
    marginTop: spacing.md,
  },
  ocrProgressContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  ocrProgressCard: {
    width: '100%',
    padding: spacing.xl,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  ocrProgressTitle: {
    flexShrink: 1,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  ocrProgressMessage: {
    fontSize: fontSize.md,
    textAlign: 'center',
  },
  ocrSpinner: {
    marginTop: spacing.xl,
    marginBottom: spacing.lg,
  },
  ocrProgressHint: {
    fontSize: fontSize.sm,
    textAlign: 'center',
  },
  // Image gallery styles
  galleryContainer: {
    flex: 1,
  },
  galleryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  galleryBackButton: {
    padding: spacing.sm,
  },
  galleryTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  galleryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: spacing.md,
    gap: spacing.md,
  },
  galleryImageContainer: {
    width: '30%',
    aspectRatio: 1,
    borderRadius: radius.md,
    overflow: 'hidden',
    position: 'relative',
  },
  galleryImage: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  galleryRemoveButton: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryImageNumber: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryImageNumberText: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.bold,
  },
  galleryAddButton: {
    width: '30%',
    aspectRatio: 1,
    borderRadius: radius.md,
    borderWidth: 2,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryAddText: {
    flexShrink: 1,
    fontSize: fontSize.xs,
    marginTop: spacing.xs,
  },
  galleryHint: {
    fontSize: fontSize.sm,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  galleryBottomBar: {
    padding: spacing.lg,
    borderTopWidth: 1,
  },
});

export default function ExtractScreen() {
  return <PublishingConfirmationProvider><ExtractScreenRoute /></PublishingConfirmationProvider>;
}
