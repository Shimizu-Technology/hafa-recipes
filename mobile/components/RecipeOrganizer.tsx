import { PINNED_TEXT_SCALE } from '@/lib/largeText';
import { TextInput } from '@/components/Themed';
import { useContext, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View as RNView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardHeight } from '@/hooks/useKeyboardHeight';
import { useSheetTop } from '@/hooks/useSheetTop';
import Ionicons from '@/components/Icon';

import { IconButton, Text, TextScaleContext, View, useColors } from '@/components/Themed';
import { fontFamily, fontSize, fontWeight, layout, radius, spacing } from '@/constants/Colors';
import type { Collection, MealPlanEntry } from '@/types/recipe';
import { ToastHost } from './Toast';
import { RecipeDetailRow } from './RecipeDetailRow';
import { StableLabel } from './StableLabel';
import { TapOutside } from './TapOutside';
import { RecipeCollectionsCard } from './RecipeCollectionsCard';
import { formatMealPlanDate, RecipeMealPlanCard } from './RecipeMealPlanCard';

type OrganizerPanel = 'collections' | 'plan' | 'notes';

type RecipeOrganizerProps = {
  recipeTitle: string;
  collections: readonly Collection[];
  areCollectionsLoading: boolean;
  onOpenCollection: (collectionId: string) => void;
  onManageCollections: () => void;
  planEntries: readonly MealPlanEntry[];
  isPlanLoading: boolean;
  hasPlanError: boolean;
  isPlanRetrying: boolean;
  onOpenPlanDate: (date: string) => void;
  onPlanRecipe: () => void;
  onRetryPlan: () => void;
  savedNote?: string | null;
  isNoteLoading: boolean;
  isNoteSaving: boolean;
  onSaveNote: (note: string) => Promise<void>;
  /** Rejects if it couldn't, after saying so. */
  onDeleteNote?: () => Promise<void>;
  /** Arriving to write a note, from the end of Cook Mode: opens it once, ready to type. */
  startNote?: boolean;
  onNoteStarted?: () => void;
  compact?: boolean;
  panels?: OrganizerPanel[];
};

const PANEL_TITLES: Record<OrganizerPanel, string> = {
  collections: 'Collections',
  plan: 'Plan',
  notes: 'Private note',
};

/** Keep a recipe's private organization tools compact until the cook needs one. */
export function RecipeOrganizer({
  recipeTitle,
  collections,
  areCollectionsLoading,
  onOpenCollection,
  onManageCollections,
  planEntries,
  isPlanLoading,
  hasPlanError,
  isPlanRetrying,
  onOpenPlanDate,
  onPlanRecipe,
  onRetryPlan,
  savedNote,
  isNoteLoading,
  isNoteSaving,
  onSaveNote,
  onDeleteNote,
  compact = false,
  panels,
  startNote = false,
  onNoteStarted,
}: RecipeOrganizerProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const sheetTop = useSheetTop();
  const [activePanel, setActivePanel] = useState<OrganizerPanel | null>(null);
  // Kept while the short sheet fades out, so its words don't change under it.
  const [shortPanel, setShortPanel] = useState<'collections' | 'plan'>('collections');
  const [isEditingNote, setIsEditingNote] = useState(false);
  const [isSubmittingNote, setIsSubmittingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(savedNote || '');
  const keyboardHeight = useKeyboardHeight(activePanel === 'notes');
  const textScale = useWindowDimensions().fontScale * useContext(TextScaleContext);
  /** Heights on screen: what the keyboard leaves, what's above the note's field in its card, and its buttons. */
  const [room, setRoom] = useState({ body: 0, above: 0, buttons: 0 });
  const measure = (part: keyof typeof room, value: number) => setRoom((current) => (current[part] === value ? current : { ...current, [part]: value }));
  const belowNote = keyboardHeight ? spacing.md : insets.bottom + spacing.xl;
  // Past this the field scrolls inside, which keeps the line being typed in view. Never less than two lines.
  const fieldLimit = Math.max(spacing.md * 2 + 44 * textScale, room.body - room.above - room.buttons - spacing.lg * 2 - spacing.md - belowNote);
  const savingNote = useRef(false);
  const isNoteSaveInFlight = isSubmittingNote || isNoteSaving;
  /** Words typed since the last save. Nothing but Save or a clear yes throws them away. */
  const hasUnsavedNote = isEditingNote && Boolean(noteDraft.trim()) && noteDraft.trim() !== (savedNote || '').trim();

  useEffect(() => {
    if (!isEditingNote) setNoteDraft(savedNote || '');
  }, [isEditingNote, savedNote]);

  useEffect(() => {
    if (!startNote || isNoteLoading) return;
    setActivePanel('notes');
    setIsEditingNote(true);
    onNoteStarted?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callback is new each render; the request isn't.
  }, [startNote, isNoteLoading]);

  const stopEditing = () => {
    setIsEditingNote(false);
    setNoteDraft(savedNote || '');
  };

  /** True once it's saved. Otherwise the screen has said why, and the words stay in the field. */
  const saveNote = async () => {
    const nextNote = noteDraft.trim();
    if (!nextNote || isNoteSaveInFlight || savingNote.current) return false;
    savingNote.current = true;
    setIsSubmittingNote(true);
    try {
      await onSaveNote(nextNote);
      setIsEditingNote(false);
      return true;
    } catch {
      return false;
    } finally {
      savingNote.current = false;
      setIsSubmittingNote(false);
    }
  };

  const askAboutNote = (leave: () => void) => Alert.alert('Save your note?', 'You have words here that aren’t saved yet.', [
    { text: 'Save note', onPress: () => { void saveNote().then(saved => { if (saved) leave(); }); } },
    { text: 'Don’t save', style: 'destructive', onPress: () => { stopEditing(); leave(); } },
    { text: 'Keep writing', style: 'cancel' },
  ]);

  const closeSheet = () => {
    if (isNoteSaveInFlight) return;
    if (hasUnsavedNote) { askAboutNote(() => setActivePanel(null)); return; }
    setActivePanel(null);
    stopEditing();
  };

  /** With nothing to list, the row does the thing itself instead of opening a sheet that only offers it. */
  const open = (panel: OrganizerPanel) => {
    if (panel === 'collections' && !areCollectionsLoading && collections.length === 0) return onManageCollections();
    if (panel === 'plan' && !isPlanLoading && !hasPlanError && planEntries.length === 0) return onPlanRecipe();
    if (panel !== 'notes') setShortPanel(panel);
    setActivePanel(panel);
  };

  const closeThen = (action: () => void) => {
    closeSheet();
    action();
  };

  const collectionSummary = areCollectionsLoading
    ? 'Checking…'
    : collections.length > 0
      ? `${collections.length} ${collections.length === 1 ? 'collection' : 'collections'}`
      : 'Not collected';
  const planSummary = isPlanLoading
    ? 'Checking…'
    : hasPlanError
      ? 'Unavailable'
      : planEntries[0]
        ? formatMealPlanDate(planEntries[0].date)
        : 'Not planned';
  const noteSummary = isNoteLoading ? 'Checking…' : savedNote ? 'View' : 'Add';

  const organizerActions: Array<{
    panel: OrganizerPanel;
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    summary: string;
  }> = [
    { panel: 'collections', icon: 'folder-outline', label: 'Collections', summary: collectionSummary },
    { panel: 'plan', icon: 'calendar-outline', label: 'Plan', summary: planSummary },
    { panel: 'notes', icon: 'pencil-outline', label: 'Private note', summary: noteSummary },
  ];

  const noteCard = (
    <RNView style={[styles.noteCard, isEditingNote && styles.writing, { backgroundColor: colors.backgroundSecondary, borderColor: colors.border }]}>
      <RNView style={styles.noteHeader}>
        <RNView style={styles.noteTitleRow}>
          <Ionicons name="lock-closed-outline" size={18} color={colors.actionText} />
          <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.noteTitle, { color: colors.text }]}>Only you can see this</Text>
        </RNView>
        {!isEditingNote && !isNoteLoading && (
          <TouchableOpacity
            onPress={() => setIsEditingNote(true)}
            disabled={isNoteSaveInFlight}
            accessibilityState={{ disabled: isNoteSaveInFlight }}
            style={[styles.editButton, { backgroundColor: colors.tint + '15' }]}
            accessibilityRole="button"
            accessibilityLabel={savedNote ? 'Edit private recipe note' : 'Add private recipe note'}
          >
            <Text style={[styles.editButtonText, { color: colors.actionText }]}>
              {savedNote ? 'Edit' : 'Add note'}
            </Text>
          </TouchableOpacity>
        )}
      </RNView>

      {isNoteLoading ? (
        <RNView style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.actionText} />
          <Text style={[styles.supportingText, { color: colors.textMuted }]}>Loading your note…</Text>
        </RNView>
      ) : isEditingNote ? (
        <>
          <TextInput
            style={[styles.noteInput, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }, room.body > 0 && { maxHeight: fieldLimit }]}
            onLayout={({ nativeEvent }) => measure('above', nativeEvent.layout.y)}
            placeholder="What would you change or remember next time?"
            placeholderTextColor={colors.textMuted}
            value={noteDraft}
            onChangeText={setNoteDraft}
            editable={!isNoteSaveInFlight}
            multiline
            autoFocus
            textAlignVertical="top"
            accessibilityLabel="Private recipe note"
          />
          <RNView style={styles.noteButtons} onLayout={({ nativeEvent }) => measure('buttons', nativeEvent.layout.height)}>
            <TouchableOpacity
              onPress={() => (hasUnsavedNote ? askAboutNote(stopEditing) : stopEditing())}
              disabled={isNoteSaveInFlight}
              style={[
                styles.secondaryButton,
                { borderColor: colors.border, opacity: isNoteSaveInFlight ? 0.5 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Cancel note editing"
              accessibilityState={{ disabled: isNoteSaveInFlight }}
            >
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.secondaryButtonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { void saveNote(); }}
              disabled={!noteDraft.trim() || isNoteSaveInFlight}
              style={[
                styles.primaryButton,
                {
                  backgroundColor: colors.tint,
                  opacity: !noteDraft.trim() || isNoteSaveInFlight ? 0.5 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Save private recipe note"
              accessibilityState={{
                disabled: !noteDraft.trim() || isNoteSaveInFlight,
                busy: isNoteSaveInFlight,
              }}
            >
              {/* "Saving…" replaces the label in the same width, so Cancel doesn't slide over (UI-07). */}
              <StableLabel maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.primaryButtonText, { color: colors.onTint }]} label={isNoteSaveInFlight ? 'Saving…' : 'Save note'}
                states={['Save note', 'Saving…']} />
            </TouchableOpacity>
          </RNView>
        </>
      ) : (
        <Text selectable={Boolean(savedNote)} style={[styles.noteText, { color: savedNote ? colors.textSecondary : colors.textMuted }]}>
          {savedNote || 'Add a private reminder, substitution, or idea for next time.'}
        </Text>
      )}
      {Boolean(savedNote) && !isEditingNote && !isNoteLoading && onDeleteNote && <TouchableOpacity accessibilityRole="button" accessibilityLabel="Delete private recipe note"
        disabled={isNoteSaveInFlight} accessibilityState={{ disabled: isNoteSaveInFlight }} style={styles.deleteNote} onPress={() => Alert.alert('Delete this note?', 'Only your note is deleted. The recipe stays as it is.', [
          { text: 'Keep note', style: 'cancel' },
          { text: 'Delete note', style: 'destructive', onPress: () => { void onDeleteNote().catch(() => undefined); } },
        ])}>
        <Text style={[styles.editButtonText, { color: colors.error }]}>Delete note</Text>
      </TouchableOpacity>}
    </RNView>
  );

  return (
    <>
      <RNView
        style={[styles.organizer, compact && [styles.compactOrganizer, { padding: 0, marginBottom: 0 }], { backgroundColor: compact ? 'transparent' : colors.backgroundSecondary, borderColor: colors.border }]}
      >
        {!compact && <RNView style={styles.organizerHeading}>
          <Text style={[styles.organizerTitle, { color: colors.text }]}>Save &amp; plan</Text>
          <Text style={[styles.organizerHint, { color: colors.textMuted }]}>Your private recipe tools</Text>
        </RNView>}
        <RNView style={[styles.actionRow, compact && { flexDirection: 'column', gap: 0 }]}>
          {organizerActions.filter(action => !panels || panels.includes(action.panel)).map((action) => compact ? (
            <RecipeDetailRow key={action.panel} icon={action.icon} title={action.label} value={action.summary}
              onPress={() => open(action.panel)} accessibilityLabel={`Open ${action.label}. ${action.summary}`} />
          ) : (
            <TouchableOpacity
              key={action.panel}
              style={[styles.action, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => open(action.panel)}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={`Open ${action.label}. ${action.summary}`}
            >
              <Ionicons name={action.icon} size={18} color={colors.actionText} />
              <Text style={[styles.actionLabel, { color: colors.text }]}>{action.label}</Text>
              <Text style={[styles.actionSummary, { color: colors.textMuted }]} numberOfLines={1}>
                {action.summary}
              </Text>
            </TouchableOpacity>
          ))}
        </RNView>
      </RNView>

      <Modal
        visible={activePanel === 'notes'}
        animationType="slide"
        presentationStyle="pageSheet"
        allowSwipeDismissal={!isNoteSaveInFlight && !hasUnsavedNote}
        onRequestClose={closeSheet}
      >
        <View style={[styles.sheet, { paddingTop: sheetTop }]}>
          <RNView style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
            <RNView style={styles.sheetHeadingCopy}>
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.sheetTitle, { color: colors.text }]}>
                {PANEL_TITLES.notes}
              </Text>
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.sheetSubtitle, { color: colors.textMuted }]} numberOfLines={1}>
                {recipeTitle}
              </Text>
            </RNView>
            <TouchableOpacity
              onPress={closeSheet}
              disabled={isNoteSaveInFlight}
              style={[styles.closeButton, { backgroundColor: colors.backgroundSecondary }]}
              accessibilityRole="button"
              accessibilityLabel="Close recipe organizer"
              accessibilityState={{ disabled: isNoteSaveInFlight }}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </TouchableOpacity>
          </RNView>

          {/* The field takes what the keyboard leaves and scrolls inside it, so the line being typed and Save stay in view. The page scrolls only where not even that fits. */}
          <RNView style={[styles.sheetBody, { paddingBottom: keyboardHeight }]}>
            <ScrollView keyboardShouldPersistTaps="handled" onLayout={({ nativeEvent }) => measure('body', nativeEvent.layout.height)}
              contentContainerStyle={[styles.sheetContent, isEditingNote && styles.writing, { paddingBottom: belowNote }]}>{noteCard}</ScrollView>
          </RNView>
        </View>
        {/* iOS draws this sheet over the screen's own toasts; that one still announces them. */}
        <ToastHost announce={false} />
      </Modal>

      {/* A few lines, so the sheet is only as tall as they are. */}
      <Modal visible={activePanel === 'collections' || activePanel === 'plan'} transparent animationType="fade" onRequestClose={closeSheet}>
        <RNView style={styles.shortBackdrop}>
          <TapOutside onPress={closeSheet} />
          <View style={[styles.shortSheet, { paddingBottom: insets.bottom + spacing.md }]}>
            <RNView style={styles.shortHeader}>
              <RNView style={styles.sheetHeadingCopy}>
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} accessibilityRole="header" style={[styles.sheetTitle, { color: colors.text }]}>{PANEL_TITLES[shortPanel]}</Text>
                <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.sheetSubtitle, { color: colors.textMuted }]}>{recipeTitle}</Text>
              </RNView>
              <IconButton icon="close" accessibilityLabel="Close" onPress={closeSheet} />
            </RNView>
            <ScrollView style={styles.shortBody} contentContainerStyle={styles.shortContent}>
              {shortPanel === 'collections' ? (
                <RecipeCollectionsCard
                  collections={collections}
                  isLoading={areCollectionsLoading}
                  onOpenCollection={(collectionId) => closeThen(() => onOpenCollection(collectionId))}
                  onManageCollections={() => closeThen(onManageCollections)}
                />
              ) : (
                <RecipeMealPlanCard
                  entries={planEntries}
                  isLoading={isPlanLoading}
                  hasError={hasPlanError}
                  isRetrying={isPlanRetrying}
                  onOpenDate={(date) => closeThen(() => onOpenPlanDate(date))}
                  onPlanRecipe={() => closeThen(onPlanRecipe)}
                  onRetry={onRetryPlan}
                />
              )}
            </ScrollView>
          </View>
        </RNView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  compactOrganizer: { padding: 0, borderWidth: 0, marginBottom: spacing.md },
  organizer: {
    borderWidth: 0,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  organizerHeading: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  organizerTitle: {
    fontFamily: fontFamily.semibold, fontWeight: '600',
    fontSize: fontSize.md,
  },
  organizerHint: {
    fontSize: fontSize.xs,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  action: {
    flex: 1,
    minWidth: 0,
    minHeight: 82,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.sm,
    borderWidth: 0,
    borderRadius: radius.md,
  },
  actionLabel: {
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.xs,
  },
  actionSummary: {
    width: '100%',
    textAlign: 'center',
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  sheet: { flex: 1 },
  sheetHeader: {
    minHeight: 68,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  sheetHeadingCopy: { flex: 1 },
  sheetTitle: {
    fontFamily: fontFamily.display,
    fontSize: fontSize.xl,
  },
  sheetSubtitle: {
    fontSize: fontSize.sm,
    marginTop: 2,
  },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shortBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  shortSheet: { maxHeight: '85%', borderTopLeftRadius: radius.xxl, borderTopRightRadius: radius.xxl, paddingTop: spacing.md },
  shortHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingHorizontal: layout.margin },
  shortBody: { flexGrow: 0 },
  shortContent: { paddingHorizontal: layout.margin, paddingTop: spacing.md },
  sheetBody: { flex: 1 },
  sheetContent: { padding: spacing.lg },
  writing: { flexGrow: 1 },
  noteCard: {
    padding: spacing.lg,
    borderWidth: 0,
    borderRadius: radius.lg,
  },
  noteHeader: {
    minHeight: 44,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  noteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexGrow: 1,
    maxWidth: '100%',
  },
  noteTitle: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  editButton: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteNote: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' },
  editButtonText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  supportingText: { fontSize: fontSize.sm },
  noteInput: {
    flexGrow: 1,
    flexBasis: 0,
    minHeight: 96,
    borderWidth: 0,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: fontSize.md,
    lineHeight: 22,
    marginTop: spacing.md,
  },
  noteText: {
    fontSize: fontSize.md,
    lineHeight: 23,
    marginTop: spacing.md,
  },
  noteButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  secondaryButton: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderWidth: 0,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  primaryButton: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  primaryButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
});
