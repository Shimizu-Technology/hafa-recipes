import { loadFailed } from '@/lib/loadFailed';
import { useContext } from 'react';
import { TextScaleContext } from '@/components/Themed';
import { TextInput } from '@/components/Themed';
import { useRecipeOwnerGeneration } from '@/hooks/useOfflineLease';
/**
 * Grocery List Screen
 * 
 * Shows the user's grocery list grouped by recipe with collapsible sections.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  StyleSheet,
  PanResponder,
  SectionList,
  useWindowDimensions,
  ScrollView,
  Modal,
  TouchableOpacity,
  RefreshControl,
  View as RNView,
  Alert,
  Keyboard,
  Platform,
  Share,
  ActivityIndicator,
  ActionSheetIOS,
  AccessibilityInfo,
  LayoutAnimation,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import Ionicons from '@/components/Icon';
import { countedName, formatIngredientAmount, formatQuantity, spokenQuantity } from '@/lib/quantityPresentation';
import { useAuth } from '@clerk/expo';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { usePantrySnapshot, useTransferGroceriesToPantry } from '@/hooks/usePantry';
import { useGroceryCollapse } from '@/hooks/useGroceryCollapse';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import { useSteadyGroceries } from '@/hooks/useSteadyGroceries';
import { iconSize } from '@/lib/largeText';
import { JUST_ADDED_SECTION_KEY, type SteadyGroceryItem } from '@/lib/steadyGroceries';

import { View, Text, Button, LIST_HEADER_TEXT_SCALE, PINNED_TEXT_SCALE, useColors } from '@/components/Themed';
import { CaptureAccountChangedError } from '@/lib/captureAccount';
import { SignInBanner } from '@/components/SignInBanner';
import EditGroceryItemModal from '@/components/EditGroceryItemModal';
import GroceryListSettingsModal from '@/components/GroceryListSettingsModal';
import { GrocerySectionHeader } from '@/components/GrocerySectionHeader';
import {
  useGroceriesOnTheWay,
  useGroceryList,
  useToggleGroceryItem,
  useDeleteGroceryItem,
  useClearCheckedItems,
  useClearAllItems,
  useAddGroceryItem,
  useGrocerySync,
  usePendingGrocerySync,
  useGroceryListInfo,
  useDeleteGroceryItems,
  useUpdateGroceryItem,
  useRestoreGroceryItem,
  GroceryListChangedError,
} from '@/hooks/useGrocery';
import { parseGroceryItemInput } from '@/lib/groceryItemInput';
import { GroceryItem } from '@/types/recipe';
import { layout, spacing, fontSize, fontFamily, fontWeight, radius } from '@/constants/Colors';
import { useTabScrollEndPadding } from '@/lib/bottomOverlay';
import { useTabScrollToTop } from '@/lib/tabScrollToTop';
import { HeaderAskButton, HeaderIconButton, headerRightOptions } from '@/components/chrome/HeaderButton';
import { SegmentedControl } from '@/components/chrome/SegmentedControl';
import { MIN_TOUCH, touchInset } from '@/components/chrome/touch';
import { AccountHeaderButton } from '@/components/TabChrome';
import { openAskHafa } from '@/lib/askPill';
import { haptics } from '@/utils/haptics';
import { showToast } from '@/lib/toast';
import { ScalePressable } from '@/components/Animated';
import {
  GrocerySection,
  groupGroceryItems,
  OTHER_GROCERY_SECTION_KEY,
  OTHER_GROCERY_SECTION_TITLE,
} from '@/lib/grocerySections';
import { appRoutes } from '@/lib/routes';
import { filterGroceryItems } from '@/lib/groceryFilters';
import {
  hasStatedIngredientAmount,
  MISSING_AMOUNT_LABEL,
  normalizeIngredientUnit,
} from '@/lib/recipeTrust';

/** A quick fold that settles before the next tap; Reduce Motion skips it. */
const SECTION_FOLD_ANIMATION = LayoutAnimation.create(200, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);

function GroceryItemRow({
  item,
  colors,
  onToggle,
  onDelete,
  onEdit,
  swiped,
  onSwipe,
  showRecipeLabel = false,
  isSharedList = false,
  scaleFontSize,
}: {
  item: SteadyGroceryItem;
  colors: ReturnType<typeof useColors>;
  onToggle: () => void;
  onDelete: () => void;
  onEdit: () => void;
  /** Whether the Delete button is showing. */
  swiped: boolean;
  onSwipe: (open: boolean) => void;
  showRecipeLabel?: boolean;
  isSharedList?: boolean;
  scaleFontSize: (size: number) => number;
}) {
  const { fontScale, width } = useWindowDimensions();
  const textScale = useContext(TextScaleContext);
  const firstLineHeight = scaleFontSize(22) * textScale * fontScale;
  const tickSize = iconSize(24, textScale * fontScale), pencilSize = iconSize(15, textScale * fontScale);
  const hasAmount = hasStatedIngredientAmount(item.quantity);
  const showMissingAmount = Boolean(item.recipe_id) && !hasAmount;
  const normalizedUnit = normalizeIngredientUnit(item.unit);
  const displayedAmount = formatIngredientAmount(item.quantity, normalizedUnit);
  const hasNotes = Boolean(item.notes && item.notes !== 'null');
  const name = hasAmount ? countedName(item.name, formatQuantity(item.quantity, normalizedUnit), normalizedUnit) : item.name;
  const itemName = [hasAmount && displayedAmount, name]
    .filter(Boolean)
    .join(' ');
  // The row groups its children, so read every visible detail in order.
  const itemLabel = [
    itemName,
    isSharedList && item.added_by_name && `Added by ${item.added_by_name}`,
    showMissingAmount && MISSING_AMOUNT_LABEL,
    showRecipeLabel && item.recipe_title && `from ${item.recipe_title}`,
    hasNotes && item.notes,
  ]
    .filter(Boolean)
    .join(', ');

  // The screen keeps one row open at a time, so a scroll or any other tap
  // closes it. The responder reads the latest handler through a ref.
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 20 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 2,
    // Once a sideways swipe has started, the list doesn't take it over.
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_, gesture) => onSwipeRef.current(gesture.dx < -40),
  })).current;
  const openMenu = () => {
    const actions = [{ text: 'Edit item', onPress: onEdit }, { text: 'Delete item', style: 'destructive' as const, onPress: onDelete }, { text: 'Cancel', style: 'cancel' as const }];
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ title: item.name, options: actions.map(action => action.text), cancelButtonIndex: 2, destructiveButtonIndex: 1 }, index => actions[index]?.onPress?.());
    else Alert.alert(item.name, undefined, actions);
  };
  const nameStyle = [styles.itemName, { fontSize: scaleFontSize(17), lineHeight: scaleFontSize(22), color: item.checked || item.removed ? colors.textSecondary : colors.text }, (item.checked || item.removed) && styles.itemNameChecked];
  // The page margins, the checkbox column, the padding, and the pencil with its gap.
  const nameWidth = width - layout.margin * 2 - 60 - 16 - 12 - pencilSize;
  const details = [hasAmount && displayedAmount, showMissingAmount && MISSING_AMOUNT_LABEL, hasNotes && item.notes, isSharedList && item.added_by_name && `Added by ${item.added_by_name}`].filter(Boolean).join(' · ');
  const detailStyle = { color: colors.textSecondary, fontSize: scaleFontSize(15), lineHeight: scaleFontSize(21), marginTop: 4 };
  if (item.removed) {
    // Someone else took it off the list. The words it had stay, unseen, to hold the row's height, so the rows below
    // don't move up under a finger; the note sits over its second line, or beside the name when there isn't one.
    return <RNView accessible accessibilityLabel={`${item.name}, removed from the list`} style={[styles.itemRow, { backgroundColor: colors.backgroundElevated }]}>
      <RNView style={[styles.itemCheck, { top: 12 + (firstLineHeight - 44) / 2 }]}>
        <Ionicons name="remove-circle-outline" size={tickSize} color={colors.textSecondary} />
      </RNView>
      <RNView style={styles.itemBody}>
        <RNView style={styles.itemText}>
          <Text fitWidth={nameWidth} style={[nameStyle, !details && styles.held]}>{name}</Text>
          {details ? <Text style={[detailStyle, styles.held]}>{details}</Text> : null}
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={[detailStyle, styles.removedNote, details ? styles.removedNoteLast : styles.removedNoteFirst]}>{details ? 'Removed from the list' : `Removed: ${name}`}</Text>
        </RNView>
        <RNView style={{ width: pencilSize }} />
      </RNView>
    </RNView>;
  }
  return <RNView {...swipe.panHandlers} style={{ flexDirection: 'row', backgroundColor: colors.backgroundElevated }}>
    <RNView style={[styles.itemRow, { flex: 1, backgroundColor: colors.backgroundElevated }]}>
      <TouchableOpacity onPress={onToggle} activeOpacity={1} style={[styles.itemCheck, { top: 12 + (firstLineHeight - 44) / 2 }]}
        accessibilityRole="checkbox" accessibilityState={{ checked: item.checked }} accessibilityLabel={spokenQuantity(itemLabel)}>
        <Ionicons name={item.checked ? 'checkmark-circle' : 'ellipse-outline'} size={tickSize} color={item.checked ? colors.actionText : colors.textSecondary} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onEdit} onLongPress={openMenu} style={styles.itemBody}
        accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`}
        accessibilityActions={[{ name: 'remove', label: `Remove ${item.name}` }]}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'remove') onDelete(); }}>
        <RNView style={styles.itemText}>
          <Text fitWidth={swiped ? undefined : nameWidth} style={nameStyle}>{name}</Text>
          {details ? <Text style={detailStyle}>{details}</Text> : null}
        </RNView>
        {/* A quiet hint that the name opens the editor; centred on the first line. */}
        {!swiped && <Ionicons name="pencil" size={pencilSize} color={colors.textSecondary} style={[styles.editHint, { width: pencilSize, marginTop: (firstLineHeight - pencilSize) / 2 }]} />}
      </TouchableOpacity>
    </RNView>
    {swiped && <TouchableOpacity onPress={onDelete} accessibilityRole="button" accessibilityLabel={`Delete ${item.name}`} style={[styles.swipeDelete, { backgroundColor: colors.destructive }]}>
      <Ionicons name="trash-outline" size={19} color={colors.onError} />
      <Text style={[styles.swipeDeleteLabel, { color: colors.onError }]}>Delete</Text>
    </TouchableOpacity>}
  </RNView>;
}

/** Signing out drops a change that was still on its way. The next account isn't told about it. */
const unlessSignedOut = (tell: () => void) => (error: unknown) => { if (!(error instanceof CaptureAccountChangedError)) tell(); };

export default function GroceryScreen() {
  const generation = useRecipeOwnerGeneration();
  return <GroceryScreenContent key={generation} />;
}

function GroceryScreenContent() {
  const { fontScale, width } = useWindowDimensions();
  // At large text, or a little over normal on the narrowest phone, the view switch, Share and Pantry get their own rows
  // so none squeezes another.
  const textScale = fontScale * useContext(TextScaleContext), stackToolbar = textScale >= 1.35 || width < 170 + 140 * textScale;
  const toolbarIcon = stackToolbar ? iconSize(17, textScale) : 17;
  const shareWord = stackToolbar || width >= 178 + 191 * textScale;
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const endPadding = useTabScrollEndPadding(spacing.xl);
  const listRef = useRef<SectionList<GroceryItem, any>>(null);
  const tabScroll = useTabScrollToTop('grocery', listRef);
  const { isLoaded, isSignedIn } = useAuth();
  const isAuthenticated = isLoaded && isSignedIn === true;
  const isGuest = isLoaded && isSignedIn === false;
  const scaleFontSize = (size: number) => size; // Shared Text applies the app preference.
  const router = useRouter();
  const { focusAdd, editItem } = useLocalSearchParams<{
    focusAdd?: string;
    editItem?: string;
  }>();
  
  // Ref for the add item input to maintain focus
  const addItemInputRef = useRef<TextInput>(null);
  
  const [addPendingSync, setAddPendingSync] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showChecked, setShowChecked] = useState(false);
  const [editingItem, setEditingItem] = useState<GroceryItem | null>(null);
  // The one row whose Delete button is showing.
  const [swipedId, setOpenSwipeId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [overflowActions, setOverflowActions] = useState<{ text: string; style?: 'destructive' | 'cancel'; onPress?: () => void }[] | null>(null);

  // Set up offline sync (syncs pending changes when back online)
  const { lastSyncResult, clearSyncResult } = useGrocerySync(isAuthenticated);
  const { data: hasQueuedChanges } = usePendingGrocerySync(isAuthenticated);
  const [newItemName, setNewItemName] = useState('');
  
  // Show alert when sync has failures
  useEffect(() => {
    if (lastSyncResult && lastSyncResult.failed === 0) setAddPendingSync(false);
    if (lastSyncResult && lastSyncResult.failed > 0) {
      Alert.alert(
        "Sync notice",
        `Some changes couldn't be synced (${lastSyncResult.failed} item${lastSyncResult.failed > 1 ? 's' : ''}). The list has been refreshed with the latest data.`,
        [
          { text: "OK", onPress: clearSyncResult }
        ]
      );
    }
  }, [lastSyncResult, clearSyncResult]);
  
  // Get list info for shared status
  const { data: listInfo, accountScopeId } = useGroceryListInfo(isAuthenticated);

  // Wait for Clerk before enabling any private grocery request.
  const {
    data: savedItems,
    isLoading,
    isFetching,
    isError: listError,
    errorUpdateCount,
    isRefetchError,
    serverConfirmedAt,
    freshness,
    refetch,
    isRefetching,
  } = useGroceryList(true, isAuthenticated);
  const isError = loadFailed({ isError: listError, isLoading, errorUpdateCount });
  // A tick shows at once. Changes are saved one at a time, and on a weak signal the one before can take seconds.
  const [pendingChecks, setPendingChecks] = useState<Record<string, { checked: boolean; tap: number }>>({});
  const allGroceryItems = useMemo(
    () => savedItems?.map((item) => pendingChecks[item.id] ? { ...item, checked: pendingChecks[item.id].checked } : item),
    [pendingChecks, savedItems],
  );
  // Someone else may have taken that row off the list meanwhile.
  const openSwipeId = allGroceryItems?.some((item) => item.id === swipedId) ? swipedId : null;
  const groceryItems = useMemo(() => showChecked ? allGroceryItems : allGroceryItems?.filter((item) => !item.checked), [allGroceryItems, showChecked]);
  const counts = useMemo(() => {
    const checked = allGroceryItems?.filter((item) => item.checked).length ?? 0;
    return { total: allGroceryItems?.length ?? 0, checked, unchecked: (allGroceryItems?.length ?? 0) - checked };
  }, [allGroceryItems]);
  const pantry = usePantrySnapshot('active', isAuthenticated);
  const transferToPantry = useTransferGroceriesToPantry();
  const transferredIds = new Set(pantry.data?.transferred_grocery_item_ids ?? []);
  // Ticked on the list that's saved, and not unticked here since.
  const readyForPantry = (savedItems ?? []).filter((item) => item.checked && (pendingChecks[item.id]?.checked ?? true) && !transferredIds.has(item.id));
  const isSharedList = listInfo?.is_shared === true;
  const reduceMotion = useReduceMotion();

  // Shared lists may change elsewhere. Quietly revalidate only after the
  // cached snapshot has aged; tab switches should never trigger pull UI.
  const lastBackgroundRefresh = useRef(0);
  const refreshOnArrival = () => {
    if (!isAuthenticated || !isSharedList || Date.now() - lastBackgroundRefresh.current <= 30_000) return;
    lastBackgroundRefresh.current = Date.now();
    void refetch({ cancelRefetch: false });
  };
  useFocusEffect(
    useCallback(() => {
      if (isAuthenticated && focusAdd === '1') {
        const focusTimer = setTimeout(() => {
          addItemInputRef.current?.focus();
          router.setParams({ focusAdd: undefined });
        }, 150);
        return () => clearTimeout(focusTimer);
      }
    }, [focusAdd, isAuthenticated, router])
  );
  const toggleMutation = useToggleGroceryItem();
  const deleteMutation = useDeleteGroceryItem();
  const clearCheckedMutation = useClearCheckedItems();
  const clearAllMutation = useClearAllItems();
  const addItemMutation = useAddGroceryItem();
  const deleteItemsMutation = useDeleteGroceryItems();
  const updateItemMutation = useUpdateGroceryItem();
  const restoreItemMutation = useRestoreGroceryItem();

  // Widget rows can open the existing edit sheet for one specific item. Wait
  // for the authenticated snapshot so a cold-start deep link is reliable.
  useEffect(() => {
    if (
      !isAuthenticated
      || !editItem
      || !groceryItems
      || isRefetching
      || isRefetchError
    ) return;
    const requestedItem = groceryItems.find((item) => item.id === editItem);
    if (requestedItem) {
      setEditingItem(requestedItem);
    } else if (!showChecked) {
      // A checked widget row may target an item hidden by the in-app filter.
      setShowChecked(true);
      return;
    }
    router.setParams({ editItem: undefined });
  }, [
    editItem,
    groceryItems,
    isRefetchError,
    isRefetching,
    isAuthenticated,
    router,
    showChecked,
  ]);

  const normalizedSearchQuery = searchQuery.trim();
  const isSearching = normalizedSearchQuery.length > 0;
  const groceriesOnTheWay = useGroceriesOnTheWay();
  const steady = useSteadyGroceries(allGroceryItems, {
    scope: JSON.stringify([accountScopeId, listInfo?.id, showChecked]), showChecked, refresh: refreshOnArrival,
    settled: !!savedItems && !isFetching && !groceriesOnTheWay,
  });
  // A search looks through the rows where they are.
  const sections = useMemo(
    () => steady.sections.flatMap((section) => {
      const data = filterGroceryItems(section.data, normalizedSearchQuery);
      return data.length ? [{ ...section, data }] : [];
    }),
    [normalizedSearchQuery, steady.sections],
  );
  // To buy or All as it is now; a search is the rows it found.
  const exportItems = useMemo<GroceryItem[]>(
    () => isSearching ? sections.flatMap((section) => section.data.filter((item: SteadyGroceryItem) => !item.removed)) : groceryItems ?? [],
    [groceryItems, isSearching, sections],
  );
  const rowCount = sections.reduce((count, section) => count + section.data.length, 0);
  const fullSections = useMemo(() => groupGroceryItems(allGroceryItems ?? groceryItems ?? []), [allGroceryItems, groceryItems]);
  // Folds belong to this account's view of this list. They are tidied against
  // the whole list, never a search or the To buy view.
  const collapseScope = useMemo(
    () => (accountScopeId && listInfo?.id ? { accountScopeId, listId: listInfo.id } : null),
    [accountScopeId, listInfo?.id],
  );
  // A recipe whose last item someone else just removed is still on screen, so it stays folded.
  const foldable = useMemo(
    () => [...fullSections, ...steady.sections.filter((section) => section.key !== JUST_ADDED_SECTION_KEY && !fullSections.some((full) => full.key === section.key))],
    [fullSections, steady.sections],
  );
  const collapse = useGroceryCollapse(collapseScope, allGroceryItems ? foldable : null);
  const showHeaders = steady.headers;
  // Searching shows every match, so folding pauses until the search clears.
  const canCollapse = showHeaders && !isSearching;
  const isSectionCollapsed = useCallback(
    (section: GrocerySection) => canCollapse && section.key !== JUST_ADDED_SECTION_KEY && collapse.isCollapsed(section),
    [canCollapse, collapse],
  );
  // A folded section keeps its header and hands the list no rows.
  const shownSections = useMemo(
    () => sections.map(section => isSectionCollapsed(section) ? { ...section, data: [] } : section),
    [isSectionCollapsed, sections],
  );
  // What others just added has no fold of its own, so it doesn't bring in "Collapse all" either.
  const foldableShown = sections.filter(section => section.key !== JUST_ADDED_SECTION_KEY);
  const anyExpanded = canCollapse && foldableShown.some(section => !isSectionCollapsed(section));

  const animateFold = () => {
    if (!reduceMotion) LayoutAnimation.configureNext(SECTION_FOLD_ANIMATION);
  };
  const toggleSection = (section: GrocerySection) => {
    haptics.light();
    animateFold();
    collapse.toggle(section);
  };
  const setAllSectionsCollapsed = (collapsed: boolean) => {
    haptics.light();
    animateFold();
    if (collapsed) collapse.setAll(foldableShown, true);
    else collapse.expandAll();
  };

  const { isPullRefreshing, onPullRefresh } = usePullToRefresh(refetch);
  
  const taps = useRef(0);
  const handleToggle = (item: GroceryItem) => {
    const change = { checked: !item.checked, tap: ++taps.current };
    steady.hold();
    haptics.light();
    setPendingChecks((pending) => ({ ...pending, [item.id]: change }));
    toggleMutation.mutateAsync({ id: item.id, checked: change.checked })
      .catch(unlessSignedOut(() => Alert.alert('Couldn’t update item', 'Your change wasn’t saved. Please try again.')))
      // The saved list has it now. A later tap on the same row is still on its way.
      .finally(() => setPendingChecks(({ [item.id]: latest, ...others }) => !latest || latest.tap === change.tap ? others : { ...others, [item.id]: latest }));
  };

  const setSwipeOpen = (id: string | null) => {
    if (id === openSwipeId) return;
    if (!reduceMotion) LayoutAnimation.configureNext(SECTION_FOLD_ANIMATION);
    setOpenSwipeId(id);
  };
  // While a row shows Delete, a tap anywhere else only closes it, as in iOS lists.
  const unlessSwipeOpen = (action: () => void) => () => {
    if (openSwipeId) setSwipeOpen(null);
    else action();
  };

  // One item goes at once, with Undo in place of a confirmation.
  const handleDelete = (item: GroceryItem) => {
    setOpenSwipeId(null);
    haptics.medium();
    deleteMutation.mutate(item.id, {
      // Undo returns the item only to the list it was deleted from.
      onSuccess: (deleted) => showToast({
        message: `Deleted ${item.name}`,
        actionLabel: 'Undo',
        onAction: () => restoreItemMutation.mutate({ item, accountScopeId: deleted.account_scope_id, listId: deleted.list.id }, {
          onError: (error) => error instanceof GroceryListChangedError
            ? Alert.alert('Your list changed', `${item.name} was on a different list, so it can’t come back here.`)
            : Alert.alert('Couldn’t bring the item back', 'Add it again from the top of your list.'),
        }),
      }),
      onError: () => Alert.alert('Couldn’t delete item', 'The item is still on your list. Please try again.'),
    });
  };

  // Clearing empties everyone's list, not only this phone's.
  const others = (listInfo?.members ?? []).filter((member) => !member.is_you).length;
  const sharedNote = !isSharedList ? '' : ` You share this list, so ${others > 1 ? `the ${others} other people on it` : 'the other person on it'} will lose ${counts.total === 1 ? 'it' : 'them'} too.`;

  const handleClearChecked = () => {
    if (counts.checked === 0) return;
    
    Alert.alert(
      'Clear checked items',
      `Remove ${counts.checked} checked item${counts.checked !== 1 ? 's' : ''}?${sharedNote}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () =>
            clearCheckedMutation.mutate(undefined, {
              onError: () => Alert.alert('Couldn’t clear checked items', 'Your list wasn’t changed. Please try again.'),
            }),
        },
      ]
    );
  };

  const handleAddCheckedToPantry = () => {
    if (!readyForPantry.length || transferToPantry.isPending) return;
    Alert.alert(
      'Add checked items to pantry?',
      `${readyForPantry.length} item${readyForPantry.length === 1 ? '' : 's'} will be saved in your ${pantry.data?.scope === 'household' ? 'household' : 'personal'} pantry. Your grocery list will stay as it is. You can add dates and edit amounts in Pantry.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Add to pantry', onPress: () => transferToPantry.mutate(readyForPantry.map((item) => ({
          grocery_item_id: item.id,
          quantity: item.quantity && /^\d{1,9}(\.\d{1,3})?$/.test(item.quantity.trim()) ? item.quantity.trim() : null,
          unit: item.unit,
          location: null,
          date_kind: null,
          date_value: null,
        })), {
          onSuccess: () => {
            haptics.success();
            showToast({
              message: `${readyForPantry.length} added to your pantry`,
              tone: 'success',
              actionLabel: 'Open pantry',
              onAction: () => router.push(appRoutes.pantry),
            });
          },
          onError: () => Alert.alert('Couldn’t add to pantry', 'Refresh your grocery list and pantry, then try again. Items already added will stay in your pantry.'),
        }) },
      ],
    );
  };

  const handleClearAll = () => {
    const totalItems = counts.total;
    
    if (totalItems === 0) return;
    
    Alert.alert(
      'Clear all items',
      `Remove all ${totalItems} item${totalItems !== 1 ? 's' : ''} from your grocery list?${sharedNote} This can’t be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear all',
          style: 'destructive',
          onPress: () =>
            clearAllMutation.mutate(undefined, {
              onError: () => Alert.alert('Couldn’t clear the list', 'Your list wasn’t changed. Please try again.'),
            }),
        },
      ]
    );
  };

  const handleClearRecipeSection = (section: GrocerySection) => {
    if (!section.recipeId) return;
    
    Alert.alert(
      'Clear recipe items',
      `Remove all ${section.totalCount} item${section.totalCount !== 1 ? 's' : ''} from "${section.title}"?${sharedNote}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => {
            haptics.medium();
            deleteItemsMutation.mutate(
              section.data.map((item) => item.id),
              { onError: () => Alert.alert('Couldn’t remove recipe items', 'Your list wasn’t changed. Please try again.') },
            );
          },
        },
      ]
    );
  };

  const handleAddItem = () => {
    const typed = newItemName;
    const entry = parseGroceryItemInput(typed);
    // It goes on top, right under this field, so unfold that group to show it arriving.
    const byHand = { key: OTHER_GROCERY_SECTION_KEY, title: OTHER_GROCERY_SECTION_TITLE };
    if (collapse.isCollapsed(byHand)) collapse.setAll([byHand], false);
    steady.hold();
    // Ready for the next one straight away: the field empties and the keyboard stays.
    setNewItemName('');
    addItemMutation.mutateAsync(entry).then((result) => {
      setAddPendingSync(result.syncStatus === 'queued');
      if (result.syncStatus === 'confirmed') haptics.success();
      // A search can hide the new row, and VoiceOver stays in the field. Otherwise the row itself says it.
      if (isSearching) showToast({ message: `Added ${entry.name}`, tone: 'success' });
      else AccessibilityInfo.announceForAccessibility(`Added ${entry.name}`);
    }, unlessSignedOut(() => {
      setNewItemName((draft) => draft || typed);
      Alert.alert('Couldn’t add item', `${entry.name} wasn’t added. Please try again.`);
    }));
  };

  const formatGroceryListAsText = () => {
    let text = `Grocery list — ${isSearching ? 'Search matches' : showChecked ? 'All' : 'To buy'}\n\n`;
    
    // Format items with simple list style
    const formatItem = (item: GroceryItem) => {
      const marker = item.checked ? '[x]' : '[ ]';
      const hasAmount = hasStatedIngredientAmount(item.quantity);
      const amount = hasAmount ? formatIngredientAmount(item.quantity, normalizeIngredientUnit(item.unit)) : '';
      const qtyUnit = amount ? `${amount} ` : '';
      const notes = item.notes && item.notes !== 'null' ? ` (${item.notes})` : '';
      const amountWarning = item.recipe_id && !hasAmount ? ` — ${MISSING_AMOUNT_LABEL}` : '';
      return `${marker} ${qtyUnit}${hasAmount ? countedName(item.name, formatQuantity(item.quantity, normalizeIngredientUnit(item.unit)), normalizeIngredientUnit(item.unit)) : item.name}${notes}${amountWarning}`;
    };

    groupGroceryItems(exportItems).forEach((section, index) => {
      if (index > 0) text += '\n';
      text += `${section.title}\n`;
      section.data.forEach(item => {
          text += formatItem(item) + '\n';
      });
    });

    return text.trim();
  };

  const handleExportList = async () => {
    if (exportItems.length === 0) {
      Alert.alert('No items in this view', 'Add some items to your grocery list first.');
      return;
    }

    const listText = formatGroceryListAsText();
    
    try {
      await Share.share({
        message: listText,
      });
    } catch {
      // Share cancelled by user - not an error
    }
  };

  const handleEdit = (item: GroceryItem) => {
    // Otherwise iOS hands focus back to "Add an item" when the sheet closes
    // and the keyboard covers the list.
    addItemInputRef.current?.blur();
    Keyboard.dismiss();
    setEditingItem(item);
  };

  const handleSaveEdit = async (updates: { name: string; quantity: string; unit: string; notes: string }) => {
    if (!editingItem) return;
    
    try {
      await updateItemMutation.mutateAsync({
        id: editingItem.id,
        changes: {
          name: updates.name,
          quantity: updates.quantity || null,
          unit: updates.unit || null,
          notes: updates.notes || null,
        },
      });
      setEditingItem(null);
    } catch {
      Alert.alert('Couldn’t update item', 'Your change wasn’t saved. Please try again.');
    }
  };

  // A list added all by hand has no header. What others add to it meanwhile does, at the end.
  const headerShown = (section: GrocerySection) => showHeaders || section.key !== OTHER_GROCERY_SECTION_KEY;

  const renderItem = ({ item, index, section }: { item: SteadyGroceryItem; index: number; section: GrocerySection }) => {
    const firstOfSheet = !headerShown(section) && index === 0 && section.key === shownSections[0]?.key;
    const lastOfSheet = index === section.data.length - 1 && section.key === shownSections[shownSections.length - 1]?.key;
    return (
      // Every section shares one sheet; only its outermost rows round their corners.
      <RNView style={{ overflow: 'hidden', ...(firstOfSheet ? { borderTopLeftRadius: 16, borderTopRightRadius: 16 } : null), ...(lastOfSheet ? { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 } : null) }}>
      <GroceryItemRow
        item={item}
        colors={colors}
        onToggle={unlessSwipeOpen(() => handleToggle(item))}
        onDelete={() => handleDelete(item)}
        onEdit={unlessSwipeOpen(() => handleEdit(item))}
        swiped={openSwipeId === item.id}
        onSwipe={open => setSwipeOpen(open ? item.id : null)}
        showRecipeLabel={false}
        isSharedList={listInfo?.is_shared ?? false}
        scaleFontSize={scaleFontSize}
      />
      {index < section.data.length - 1 && <RNView style={{ height: StyleSheet.hairlineWidth, marginLeft: 60, backgroundColor: colors.hairline }} />}
      </RNView>
    );
  };

  const renderSectionHeader = ({ section }: { section: GrocerySection }) => {
    if (!headerShown(section)) return null;
    const whole = fullSections.find(candidate => candidate.key === section.key);
    return <GrocerySectionHeader
      onShowMenu={setOverflowActions}
      section={section}
      isCollapsed={isSectionCollapsed(section)}
      isCollapsible={canCollapse && section.key !== JUST_ADDED_SECTION_KEY}
      onToggle={unlessSwipeOpen(() => toggleSection(section))}
      first={section.key === shownSections[0]?.key}
      last={section.key === shownSections[shownSections.length - 1]?.key}
      onOpenRecipe={(recipeId) => router.push(appRoutes.recipe(recipeId))}
      onClearSection={whole?.recipeId ? () => handleClearRecipeSection(whole) : undefined}
    />;
  };

  const ListEmpty = () => {
    if (!isLoaded) {
      return (
        <RNView style={styles.emptyContainer}>
          <ActivityIndicator size="large" color={colors.actionText} />
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
            Checking your account…
          </Text>
        </RNView>
      );
    }

    if (isGuest) {
      return (
        <RNView style={styles.emptyContainer}>
          <RNView style={[styles.guestIconContainer, { backgroundColor: colors.tint + '15' }]}>
            <Ionicons name="basket-outline" size={42} color={colors.actionText} />
          </RNView>
          <Text style={[styles.emptyTitle, { color: colors.text }]}>One list for the whole meal</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
            Sign in to add ingredients from recipes, plan your shopping trip, and keep your list in sync.
          </Text>
          <Button
            title="Browse recipes"
            variant="outline"
            onPress={() => router.push(appRoutes.discover)}
            style={styles.emptyPrimaryAction}
          />
        </RNView>
      );
    }

    // Show loading indicator if data is being fetched
    if (isLoading && !isError) {
      return (
        <RNView style={styles.emptyContainer}>
          <ActivityIndicator size="large" color={colors.actionText} />
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary, marginTop: spacing.md }]}>
            Loading your grocery list...
          </Text>
        </RNView>
      );
    }

    if (isError && !groceryItems?.length) {
      return (
        <RNView style={styles.emptyContainer}>
          <Ionicons name="cloud-offline-outline" size={56} color={colors.textMuted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Couldn’t load your list</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>Check your connection and try again.</Text>
          <Button
            title={isFetching ? 'Trying again…' : 'Try again'}
            onPress={() => refetch()}
            disabled={isFetching}
            style={styles.emptyPrimaryAction}
          />
        </RNView>
      );
    }

    if (isSearching) {
      return (
        <RNView style={styles.emptyContainer}>
          <Ionicons name="search-outline" size={56} color={colors.textMuted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>No matching items</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>Try another search or clear it to see your list.</Text>
          <Button
            title="Clear search"
            variant="outline"
            onPress={() => setSearchQuery('')}
            style={styles.emptyPrimaryAction}
          />
        </RNView>
      );
    }

    if (!showChecked && counts.checked > 0) {
      return (
        <RNView style={styles.emptyContainer}>
          <Ionicons name="checkmark-circle-outline" size={64} color={colors.success} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Everything is checked off</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>Nice work. You can review checked items or clear them when you’re ready.</Text>
          <Button
            title="View all items"
            variant="outline"
            onPress={() => setShowChecked(true)}
            style={styles.emptyPrimaryAction}
          />
        </RNView>
      );
    }
    
    return (
      <RNView style={styles.emptyContainer}>
        <Ionicons name="cart-outline" size={64} color={colors.textMuted} />
        <Text style={[styles.emptyTitle, { color: colors.text }]}>
          Your grocery list is empty
        </Text>
        <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
          Add items manually above, or add ingredients from a recipe
        </Text>
        <RNView style={styles.emptyActions}>
          <Button
            title="Browse recipes"
            onPress={() => router.push(appRoutes.discover)}
            style={styles.emptyAction}
          />
          {isAuthenticated && (
            <Button
              title="Open meal plan"
              variant="outline"
              onPress={() => router.push(appRoutes.planner)}
              style={styles.emptyAction}
            />
          )}
        </RNView>
      </RNView>
    );
  };

  // Handle overflow menu actions
  const handleShowOverflowMenu = () => {
    haptics.light();
    const hasCheckedItems = counts.checked > 0;
    const hasItems = counts.total > 0;
    
    const options: { text: string; style?: 'destructive' | 'cancel'; onPress?: () => void }[] = [];
    
    if (hasCheckedItems) {
      options.push({
        text: `Clear checked (${counts.checked})`,
        onPress: handleClearChecked,
      });
    }
    
    if (hasItems) {
      options.push({
        text: `Export text — ${isSearching ? 'Search matches' : showChecked ? 'All' : 'To buy'}`,
        onPress: handleExportList,
      });
      options.push({
        text: 'Clear all items',
        style: 'destructive',
        onPress: handleClearAll,
      });
    }
    
    options.push({ text: 'Cancel', style: 'cancel' });
    
    options.unshift({ text: 'Household sharing', onPress: () => setShowSettings(true) },
      { text: 'Account & settings', onPress: () => router.push('/settings') },
      { text: 'Refresh list', onPress: () => { void refetch(); } });
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({
      options: options.map(option => option.text), cancelButtonIndex: options.length - 1,
      destructiveButtonIndex: options.findIndex(option => option.text === 'Clear all items'),
    }, index => options[index]?.onPress?.());
    else setOverflowActions(options);
  };

  // The summary stays while there are rows, also when every one of them is ticked.
  const rowsShown = steady.sections.length > 0;

  // In full where it has a line to itself and for VoiceOver, and in a word or two after the count.
  const [syncStatus, syncWord] = addPendingSync || hasQueuedChanges ? ['Saved on this device · waiting to sync', 'waiting to sync']
    : hasQueuedChanges === undefined || freshness === 'checking' ? ['Checking sync status…', 'checking…']
      : freshness === 'offline' ? ['Offline · showing this device’s list', 'offline']
        : freshness === 'stale' || isRefetchError ? ['Couldn’t refresh · showing this device’s list', 'couldn’t refresh'] : ['', ''];

  const countText = isSearching ? `${rowCount} match${rowCount === 1 ? '' : 'es'}` : counts.unchecked === 1 ? '1 item left' : `${counts.unchecked} items left`;
  const summaryText = !isSearching && listInfo?.is_shared ? `Shared · ${countText}` : countText;

  // iOS lays its own cool gray over the field's color, so in the dark it starts from one that ends up as the filter buttons' brown.
  const searchBarColors = { barTintColor: Platform.OS === 'ios' ? colors.searchFieldUnderGray : colors.surface2, textColor: colors.text, hintTextColor: colors.textSecondary, headerIconColor: colors.textSecondary, tintColor: colors.actionText };

  return (
    <>
      <Stack.Screen options={{ title: 'Grocery', headerLargeTitleStyle: { fontFamily: fontFamily.display, fontSize: 34, color: colors.text }, headerTitleStyle: { fontFamily: fontFamily.semibold, color: colors.text }, headerSearchBarOptions: { placement: 'stacked', placeholder: 'Search grocery list', ...searchBarColors, onChangeText: event => setSearchQuery(event.nativeEvent.text), onCancelButtonPress: () => setSearchQuery('') }, ...headerRightOptions(() => <>{isAuthenticated && <HeaderAskButton onPress={openAskHafa} />}{isAuthenticated && <HeaderIconButton icon="ellipsis-horizontal" accessibilityLabel="More grocery list actions" onPress={handleShowOverflowMenu} />}<AccountHeaderButton /></>) }} />
      <SectionList
        ref={listRef}
        {...tabScroll}
        onTouchStart={steady.hold}
        onScrollBeginDrag={event => {
          tabScroll.onScrollBeginDrag(event);
          if (openSwipeId) setSwipeOpen(null);
        }}
        style={[styles.container, { backgroundColor: colors.groupedBackground }]}
        key={fontScale}
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={<RNView style={styles.header}>
        {isGuest && <SignInBanner message="Sign in to create grocery lists" />}
        {/* Editing controls appear only when there is an authenticated list. */}
        {isAuthenticated && (
          <>
        <RNView style={[styles.addItemRow, { backgroundColor: colors.backgroundElevated, borderColor: colors.border }]}>
          <Ionicons name="add-circle-outline" size={iconSize(24, textScale)} color={colors.actionText} />
          <TextInput ref={addItemInputRef} style={[styles.addItemInput, { color: colors.text }]}
            placeholder="Add an item" maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} placeholderTextColor={colors.textSecondary} value={newItemName} onChangeText={setNewItemName}
            onSubmitEditing={() => newItemName.trim() ? handleAddItem() : addItemInputRef.current?.blur()} returnKeyType="done" submitBehavior="submit" maxLength={255} accessibilityLabel="Add an item" />
        </RNView>

        {Platform.OS === 'web' && <TextInput accessibilityLabel="Search grocery list" placeholder="Search grocery list" placeholderTextColor={colors.textSecondary}
          value={searchQuery} onChangeText={setSearchQuery} style={{ minHeight: 44, padding: 12, borderRadius: 10, marginBottom: 8, backgroundColor: colors.surface2, color: colors.text }} />}

        {/* Focus the shopping view while keeping completed items close by. */}
        <RNView style={[styles.viewRow, stackToolbar && styles.viewRowStacked]}>
          {(counts.total > 0 || steady.sections.length > 0) && <RNView style={stackToolbar ? undefined : { flex: 1 }}>
            <SegmentedControl accessibilityLabel="Grocery view" value={showChecked ? 'all' : 'toBuy'} onChange={value => { setOpenSwipeId(null); setShowChecked(value === 'all'); }}
              options={[{ value: 'toBuy', label: 'To buy' }, { value: 'all', label: 'All' }]} />
          </RNView>}
          {/* Household sharing, here with an empty list too: it often comes before the first item. Only the icon where its word would squeeze the view switch. */}
          <TouchableOpacity onPress={() => setShowSettings(true)} accessibilityRole="button" accessibilityLabel={listInfo?.is_shared ? 'Household sharing' : 'Share with household'} style={[styles.toolbarTarget, stackToolbar && styles.toolbarTargetStacked]}>
            <RNView style={[styles.toolbarButton, stackToolbar && styles.toolbarButtonStacked, { backgroundColor: colors.surface2 }]}>
              <Ionicons name="people-outline" size={toolbarIcon} color={colors.textSecondary} />
              {shareWord && <Text numberOfLines={1} maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.toolbarLabel, { color: colors.text }]}>{listInfo?.is_shared ? 'Shared' : 'Share'}</Text>}
            </RNView>
          </TouchableOpacity>
          {/* Same height, fill and corners as the view switch beside it. */}
          <TouchableOpacity onPress={() => router.push(appRoutes.pantry)} accessibilityRole="button" accessibilityLabel="Open my pantry" style={[styles.toolbarTarget, stackToolbar && styles.toolbarTargetStacked]}>
            <RNView style={[styles.toolbarButton, stackToolbar && styles.toolbarButtonStacked, { backgroundColor: colors.surface2 }]}>
              <Ionicons name="basket-outline" size={toolbarIcon} color={colors.textSecondary} />
              <Text numberOfLines={1} maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.toolbarLabel, { color: colors.text }]}>Pantry</Text>
            </RNView>
          </TouchableOpacity>
        </RNView>

        {rowsShown && <RNView style={styles.summaryRow}>
          {/* The sync state goes after the count, over the plain summary. That one stays underneath, unseen, so the row keeps
              its shape and a check-off that queues offline doesn't push the list down (UI-07). Its least width, the same with or
              without them, is what the sync words need: where that isn't left beside Collapse all, the action wraps below. */}
          <RNView style={[styles.summaryWords, { minWidth: SYNC_WORDS_ROOM * Math.min(textScale, LIST_HEADER_TEXT_SCALE) }]}>
            <Text accessible={!syncStatus} accessibilityElementsHidden={Boolean(syncStatus)} importantForAccessibility={syncStatus ? 'no-hide-descendants' : 'auto'}
              maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.summaryText, { color: colors.textSecondary }, Boolean(syncStatus) && styles.held]}>{summaryText}</Text>
            <Text testID="grocery-sync-status" accessibilityLiveRegion="polite" accessibilityLabel={syncStatus ? `${summaryText}. ${syncStatus}` : undefined}
              accessible={Boolean(syncStatus)} accessibilityElementsHidden={!syncStatus} importantForAccessibility={syncStatus ? 'auto' : 'no-hide-descendants'}
              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE}
              style={[styles.summaryText, styles.summaryOver, { color: colors.textSecondary }]}>{syncStatus ? `${countText} · ${syncWord}` : ''}</Text>
          </RNView>
          {canCollapse && foldableShown.length > 1 && <TouchableOpacity onPress={() => setAllSectionsCollapsed(anyExpanded)} accessibilityRole="button"
            accessibilityLabel={anyExpanded ? 'Collapse all recipes' : 'Expand all recipes'} style={styles.summaryAction}>
            <Text maxFontSizeMultiplier={LIST_HEADER_TEXT_SCALE} style={[styles.summaryActionText, { color: colors.actionText }]}>{anyExpanded ? 'Collapse all' : 'Expand all'}</Text>
          </TouchableOpacity>}
        </RNView>}

        {/* Without a summary to follow it has this line to itself, blank when there's nothing to say so the words below don't move. */}
        {!rowsShown && <Text testID="grocery-sync-status" accessibilityLiveRegion="polite" accessible={Boolean(syncStatus)} accessibilityElementsHidden={!syncStatus} importantForAccessibility={syncStatus ? 'auto' : 'no-hide-descendants'}
          numberOfLines={1} adjustsFontSizeToFit minimumFontScale={1 / PINNED_TEXT_SCALE} maxFontSizeMultiplier={PINNED_TEXT_SCALE}
          style={[styles.syncText, { color: colors.textSecondary }]}>
          {syncStatus || '\u00a0'}
        </Text>}
          </>
        )}
      </RNView>}
        sections={isAuthenticated ? shownSections : []}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={ListEmpty}
        ListFooterComponent={isAuthenticated ? <RNView>
        {/* Keeps its place when nothing is ticked: at the end of the list, one that came and went would move the rows. */}
        {(rowsShown || readyForPantry.length > 0) && <TouchableOpacity
          onPress={handleAddCheckedToPantry}
          disabled={transferToPantry.isPending || readyForPantry.length === 0}
          accessibilityElementsHidden={readyForPantry.length === 0}
          importantForAccessibility={readyForPantry.length ? 'auto' : 'no-hide-descendants'}
          style={[styles.pantryLink, { backgroundColor: colors.successSoft }, readyForPantry.length === 0 && styles.held]}
          accessibilityRole="button"
          accessibilityLabel={`Add ${readyForPantry.length} checked item${readyForPantry.length === 1 ? '' : 's'} to pantry`}
        >
          <Ionicons name="checkmark-circle-outline" size={19} color={colors.success} />
          <Text style={{ color: colors.success, fontWeight: fontWeight.semibold, flex: 1 }}>
            {transferToPantry.isPending ? 'Adding to pantry…' : `Add ${readyForPantry.length} checked item${readyForPantry.length === 1 ? '' : 's'} to pantry`}
          </Text>
          <Ionicons name="chevron-forward" size={17} color={colors.success} />
        </TouchableOpacity>}
</RNView> : null}
        contentContainerStyle={[
          styles.listContent,
          {
            paddingBottom: endPadding,
          },
        ]}
        showsVerticalScrollIndicator={false}
        stickySectionHeadersEnabled={false}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
        refreshControl={isAuthenticated ? (
          <RefreshControl
            refreshing={isPullRefreshing}
            onRefresh={onPullRefresh}
            tintColor={colors.tint}
          />
        ) : undefined}
      />

      {isAuthenticated && <Modal visible={overflowActions !== null} transparent animationType="fade" onRequestClose={() => setOverflowActions(null)}>
        <RNView style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
          <RNView style={{ backgroundColor: colors.backgroundElevated, padding: 16, paddingBottom: Math.max(16, insets.bottom), borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '80%' }}>
            <ScrollView>
              {overflowActions?.map(action => <TouchableOpacity key={action.text} accessibilityRole="button" accessibilityLabel={action.text}
                style={{ minHeight: 50, paddingVertical: 12 }} onPress={() => { setOverflowActions(null); action.onPress?.(); }}>
                <Text style={{ color: action.style === 'destructive' ? colors.destructive : colors.text }}>{action.text}</Text>
              </TouchableOpacity>)}
            </ScrollView>
          </RNView>
        </RNView>
      </Modal>}

      {/* Edit Modal */}
      {isAuthenticated && <EditGroceryItemModal
        visible={!!editingItem}
        onClose={() => setEditingItem(null)}
        onSave={handleSaveEdit}
        onDelete={() => {
          if (!editingItem) return;
          setEditingItem(null);
          handleDelete(editingItem);
        }}
        item={editingItem}
        isLoading={updateItemMutation.isPending}
      />}

      {/* Settings Modal */}
      {isAuthenticated && <GroceryListSettingsModal
        isVisible={showSettings}
        onClose={() => setShowSettings(false)}
      />}

    </>
  );
}

// The tap padding above and below the 20pt summary line, so Collapse all is a 44pt target at default text.
const SUMMARY_TAP_PADDING = touchInset(20);
/** "114 items left · couldn’t refresh" is about 230 points wide at the summary's 15, and stays readable at 60% of its size. */
const SYNC_WORDS_ROOM = 138;

const styles = StyleSheet.create({
  pantryLink: {
    minHeight: 48,
    // Matches the grocery sheet above it.
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    marginTop: spacing.sm,
  },
  container: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: layout.margin,
    paddingTop: layout.underHeader,
    paddingBottom: spacing.xxl,
  },
  // With the summary's own tap padding, the list starts one spacing.md below its words.
  header: {
    paddingBottom: spacing.md - SUMMARY_TAP_PADDING,
    paddingHorizontal: 0,
  },
  viewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  // 44pt target around the 36pt control, like the segmented track.
  toolbarTarget: { minHeight: 44, marginVertical: -4, justifyContent: 'center' },
  // On its own row, the row's gap is the whole gap.
  toolbarTargetStacked: { marginVertical: 0 },
  toolbarButton: { minHeight: 36, borderRadius: 10, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  viewRowStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
  toolbarButtonStacked: { justifyContent: 'center', paddingVertical: 6 },
  toolbarLabel: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  // Add field, toolbar, summary and list sit one spacing.md apart.
  // Collapse all's whole 44pt target sits inside its row, so every point of it takes touches. The text and the
  // action carry the same fixed tap padding and sit at the row's top, so at any text size or wrap the summary
  // text stays spacing.md under the toolbar and lines up with the action's label. At the largest text on a
  // narrow phone the action wraps under the summary rather than squeezing it into a sliver.
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', columnGap: 12, minHeight: MIN_TOUCH, marginTop: spacing.md - SUMMARY_TAP_PADDING, paddingLeft: 4 },
  summaryWords: { flexGrow: 1, flexShrink: 1 },
  summaryOver: { position: 'absolute', top: 0, left: 0, right: 0 },
  summaryText: { paddingVertical: SUMMARY_TAP_PADDING, fontSize: 15, lineHeight: 20, fontWeight: '500' },
  syncText: { fontSize: 13, lineHeight: 18, paddingLeft: 4, marginTop: spacing.md },
  // flexShrink lets the label wrap inside the row when even its own line is narrower than it (largest text, 320pt).
  summaryAction: { flexShrink: 1, minHeight: MIN_TOUCH, paddingVertical: SUMMARY_TAP_PADDING, paddingHorizontal: 4 },
  summaryActionText: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    fontSize: fontSize.xxl,
    fontWeight: fontWeight.bold,
  },
  headerButtons: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
    marginBottom: spacing.md,
  },
  subtitleIcon: {
    marginRight: spacing.xs,
  },
  subtitleText: {
    fontSize: fontSize.sm,
  },
  subtitleSpinner: {
    marginLeft: spacing.sm,
  },
  addItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    marginBottom: spacing.md,
    overflow: 'hidden',
  },
  addItemInput: {
    flex: 1,
    paddingHorizontal: spacing.md,
    // No line height: iOS sits one-line text low in it and cuts the tails of g and p.
    paddingVertical: 12,
    minHeight: 52,
    fontSize: fontSize.md,
  },
  addButton: {
    padding: spacing.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  searchRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.sm,
  },
  searchInput: {
    flex: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    fontSize: fontSize.sm,
  },
  clearSearchButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  viewSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: radius.md,
  },
  viewOption: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    justifyContent: 'center',
  },
  viewOptionText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  overflowButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  // Item styles
  itemBody: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  itemText: { flex: 1 },
  editHint: { opacity: 0.6 },
  // Unseen, but still taking its room.
  held: { opacity: 0 },
  removedNote: { position: 'absolute', left: 0, right: 0, marginTop: 0 },
  removedNoteFirst: { top: 0 },
  removedNoteLast: { bottom: 0 },
  swipeDelete: { minWidth: 88, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', gap: 2 },
  swipeDeleteLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  itemCheck: { position: 'absolute', left: 6, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  itemRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: 60,
    paddingRight: 16,
    paddingVertical: 12,
    borderRadius: 0,
    borderWidth: 0,
    marginBottom: 0,
  },
  checkbox: {
    marginRight: 12,
  },
  itemContent: {
    flex: 1,
  },
  itemName: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
    flexShrink: 1,
  },
  itemNameWithLabel: {
    flex: 1,
    flexShrink: 1,
    maxWidth: '70%',
  },
  itemNameRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    flexWrap: 'wrap',
  },
  itemNameChecked: {
    textDecorationLine: 'line-through',
  },
  addedByLabel: {
    fontSize: fontSize.xs,
    fontStyle: 'italic',
    flexShrink: 0,
    maxWidth: '30%',
  },
  recipeLabel: {
    fontSize: fontSize.xs,
    marginTop: 2,
    fontStyle: 'italic',
  },
  itemNotes: {
    fontSize: fontSize.xs,
    marginTop: 2,
  },
  missingAmount: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
    marginTop: 2,
  },
  editButton: {
    minWidth: 44,
    minHeight: 44,
    // 44pt target without making single-line rows taller.
    marginVertical: -5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteButton: {
    minWidth: 44,
    minHeight: 44,
    // 44pt target without making single-line rows taller.
    marginVertical: -5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: 16,
  },
  guestIconContainer: {
    width: 76,
    height: 76,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
    marginTop: spacing.md,
  },
  emptySubtitle: {
    fontSize: fontSize.md,
    textAlign: 'center',
    lineHeight: 22,
  },
  emptyActions: {
    width: '100%',
    maxWidth: 320,
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  emptyPrimaryAction: {
    width: '100%',
    maxWidth: 320,
    marginTop: spacing.lg,
  },
  emptyAction: {
    width: '100%',
  },
});
