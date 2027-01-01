import { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Modal,
  ScrollView,
  useWindowDimensions,
  View as RNView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@/components/Icon';

import { PINNED_TEXT_SCALE, Text, View, useColors } from '@/components/Themed';
import { formatTagLabel } from '@/lib/recipeDetailPresentation';
import { TapOutside } from '@/components/TapOutside';
import { ScalePressable } from '@/components/Animated';
import { spacing, fontSize, fontWeight, radius } from '@/constants/Colors';

// Filter options
export const SOURCE_FILTERS = [
  { key: 'all', label: 'All Sources', icon: 'apps-outline' },
  { key: 'tiktok', label: 'TikTok', icon: 'logo-tiktok' },
  { key: 'youtube', label: 'YouTube', icon: 'logo-youtube' },
  { key: 'instagram', label: 'Instagram', icon: 'logo-instagram' },
  { key: 'website', label: 'Website', icon: 'globe-outline' },
  { key: 'manual', label: 'Written in Håfa', icon: 'create-outline' },
] as const;

const TIME_FILTERS = [
  { key: 'all', label: 'Any Time', icon: 'time-outline' },
  { key: 'quick', label: 'Under 30 min', icon: 'flash-outline' },
  { key: 'medium', label: '30-60 min', icon: 'timer-outline' },
  { key: 'long', label: 'Over 60 min', icon: 'hourglass-outline' },
] as const;

const SORT_OPTIONS = [
  { key: 'recent', label: 'Recent', icon: 'time-outline' },
  { key: 'popular', label: 'Popular', icon: 'heart-outline' },
  { key: 'random', label: 'Random', icon: 'shuffle-outline' },
] as const;

const OWNERSHIP_FILTERS = [
  { key: 'all', label: 'All', icon: 'albums-outline' },
  { key: 'own', label: 'My Recipes', icon: 'person-outline' },
  { key: 'saved', label: 'Saved', icon: 'bookmark' },
] as const;

const MEAL_TYPE_FILTERS = [
  { key: 'all', label: 'All Meals', icon: 'restaurant-outline' },
  { key: 'breakfast', label: 'Breakfast', icon: 'sunny-outline' },
  { key: 'lunch', label: 'Lunch', icon: 'cafe-outline' },
  { key: 'dinner', label: 'Dinner', icon: 'moon-outline' },
  { key: 'snack', label: 'Snack', icon: 'nutrition-outline' },
  { key: 'dessert', label: 'Dessert', icon: 'ice-cream-outline' },
] as const;

export type SourceFilter = typeof SOURCE_FILTERS[number]['key'];
export type TimeFilter = typeof TIME_FILTERS[number]['key'];
export const cookTimeLabel = (key: TimeFilter) => TIME_FILTERS.find(option => option.key === key)!.label;
export type SortOption = typeof SORT_OPTIONS[number]['key'];
export type OwnershipFilter = typeof OWNERSHIP_FILTERS[number]['key'];
export type MealTypeFilter = typeof MEAL_TYPE_FILTERS[number]['key'];

export interface FilterState {
  sourceFilter: SourceFilter;
  timeFilter: TimeFilter;
  selectedTags: string[];
  sortOrder?: SortOption;
  hideMyRecipes?: boolean;
  mealTypeFilter?: MealTypeFilter;
  ownershipFilter?: OwnershipFilter;
}

interface FilterBottomSheetProps {
  visible: boolean;
  onClose: () => void;
  onApply: (filters: FilterState) => void;
  initialFilters: FilterState;
  popularTags?: { tag: string; count: number }[];
  // Ownership filter (My Recipes page)
  showOwnershipFilter?: boolean;
  // Discover-specific options
  showSortOption?: boolean;
  showHideMyRecipes?: boolean;
  // Meal type filter
  showMealTypeFilter?: boolean;
}

export default function FilterBottomSheet({
  visible,
  onClose,
  onApply,
  initialFilters,
  popularTags = [],
  showOwnershipFilter = false,
  showSortOption = false,
  showHideMyRecipes = false,
  showMealTypeFilter = false,
}: FilterBottomSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const stackFooter = fontScale >= 1.3;

  // Local state for filters (applied on "Apply" button)
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(initialFilters.sourceFilter);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>(initialFilters.timeFilter);
  const [selectedTags, setSelectedTags] = useState<string[]>(initialFilters.selectedTags);
  const [sortOrder, setSortOrder] = useState<SortOption>(initialFilters.sortOrder || 'recent');
  const [hideMyRecipes, setHideMyRecipes] = useState<boolean>(initialFilters.hideMyRecipes || false);
  const [mealTypeFilter, setMealTypeFilter] = useState<MealTypeFilter>(initialFilters.mealTypeFilter || 'all');
  
  const [ownershipFilter, setOwnershipFilter] = useState<OwnershipFilter>(initialFilters.ownershipFilter || 'all');
  const incomingFilters = useRef(initialFilters);
  incomingFilters.current = initialFilters;

  // Snapshot once per opening. Background refetches must not erase an open draft.
  useEffect(() => {
    if (visible) {
      const initialFilters = incomingFilters.current;
      setOwnershipFilter(initialFilters.ownershipFilter || 'all');
      setSourceFilter(initialFilters.sourceFilter);
      setTimeFilter(initialFilters.timeFilter);
      setSelectedTags(initialFilters.selectedTags);
      setSortOrder(initialFilters.sortOrder || 'recent');
      setHideMyRecipes(initialFilters.hideMyRecipes || false);
      setMealTypeFilter(initialFilters.mealTypeFilter || 'all');
    }
  }, [visible]);
  
  const isTagSelected = (tag: string) =>
    selectedTags.some(t => t.toLowerCase() === tag.toLowerCase());

  const toggleTag = (tag: string) => {
    setSelectedTags(prev =>
      prev.some(t => t.toLowerCase() === tag.toLowerCase())
        ? prev.filter(t => t.toLowerCase() !== tag.toLowerCase())
        : [...prev, tag]
    );
  };

  const handleApply = () => {
    onApply({ sourceFilter, timeFilter, selectedTags, sortOrder, hideMyRecipes, mealTypeFilter, ownershipFilter });
    onClose();
  };

  const handleClear = () => {
    setOwnershipFilter('all');
    setSourceFilter('all');
    setTimeFilter('all');
    setSelectedTags([]);
    setSortOrder('recent');
    setHideMyRecipes(false);
    setMealTypeFilter('all');
  };

  const activeFilterCount = 
    (ownershipFilter !== 'all' ? 1 : 0) +
    (sourceFilter !== 'all' ? 1 : 0) + 
    (timeFilter !== 'all' ? 1 : 0) + 
    selectedTags.length +
    (hideMyRecipes ? 1 : 0) +
    (mealTypeFilter !== 'all' ? 1 : 0);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <RNView style={styles.overlay}>
        <TapOutside onPress={onClose} />
        <RNView
          style={[
            styles.sheet, 
            { 
              backgroundColor: colors.background,
              paddingBottom: insets.bottom + spacing.md,
            }
          ]}
        >
          {/* Handle bar */}
          <RNView style={styles.handleContainer}>
            <RNView style={[styles.handle, { backgroundColor: colors.border }]} />
          </RNView>

          {/* Header */}
          <RNView style={styles.header}>
            <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.title, { color: colors.text }]}>Filters</Text>
            <ScalePressable onPress={onClose} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }} accessibilityRole="button" accessibilityLabel="Close filters">
              <Ionicons name="close" size={24} color={colors.textMuted} />
            </ScalePressable>
          </RNView>

          <ScrollView 
            style={styles.content}
            showsVerticalScrollIndicator={false}
          >
            {/* Source Filter */}
            <RNView style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>Source</Text>
              <RNView style={styles.chipContainer}>
                {SOURCE_FILTERS.map((filter) => (
                  <ScalePressable
                    key={filter.key}
                    onPress={() => setSourceFilter(filter.key)}
                    accessibilityRole="radio"
                    accessibilityLabel={filter.label}
                    accessibilityState={{ selected: sourceFilter === filter.key, checked: sourceFilter === filter.key }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: sourceFilter === filter.key 
                          ? colors.text
                          : colors.backgroundSecondary,
                        borderColor: sourceFilter === filter.key 
                          ? colors.text
                          : colors.border,
                      },
                    ]}
                  >
                    <Ionicons
                      name={filter.icon as any}
                      size={16}
                      color={sourceFilter === filter.key ? colors.background : colors.textMuted}
                    />
                    <Text
                      style={[
                        styles.chipText,
                        { color: sourceFilter === filter.key ? colors.background : colors.text },
                      ]}
                    >
                      {filter.label}
                    </Text>
                  </ScalePressable>
                ))}
              </RNView>
            </RNView>

            {/* Time Filter */}
            <RNView style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>Cook Time</Text>
              <RNView style={styles.chipContainer}>
                {TIME_FILTERS.map((filter) => (
                  <ScalePressable
                    key={filter.key}
                    onPress={() => setTimeFilter(filter.key)}
                    accessibilityRole="radio"
                    accessibilityLabel={filter.label}
                    accessibilityState={{ selected: timeFilter === filter.key, checked: timeFilter === filter.key }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: timeFilter === filter.key 
                          ? colors.text
                          : colors.backgroundSecondary,
                        borderColor: timeFilter === filter.key 
                          ? colors.text
                          : colors.border,
                      },
                    ]}
                  >
                    <Ionicons
                      name={filter.icon as any}
                      size={16}
                      color={timeFilter === filter.key ? colors.background : colors.textMuted}
                    />
                    <Text
                      style={[
                        styles.chipText,
                        { color: timeFilter === filter.key ? colors.background : colors.text },
                      ]}
                    >
                      {filter.label}
                    </Text>
                  </ScalePressable>
                ))}
              </RNView>
            </RNView>

            {/* Meal Type Filter */}
            {showMealTypeFilter && (
              <RNView style={styles.section}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Meal Type</Text>
                <RNView style={styles.chipContainer}>
                  {MEAL_TYPE_FILTERS.map((filter) => (
                    <ScalePressable
                      key={filter.key}
                      onPress={() => setMealTypeFilter(filter.key)}
                      accessibilityRole="radio"
                      accessibilityLabel={filter.label}
                      accessibilityState={{ selected: mealTypeFilter === filter.key, checked: mealTypeFilter === filter.key }}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: mealTypeFilter === filter.key 
                            ? colors.text
                            : colors.backgroundSecondary,
                          borderColor: mealTypeFilter === filter.key 
                            ? colors.text
                            : colors.border,
                        },
                      ]}
                    >
                      <Ionicons
                        name={filter.icon as any}
                        size={16}
                        color={mealTypeFilter === filter.key ? colors.background : colors.textMuted}
                      />
                      <Text
                        style={[
                          styles.chipText,
                          { color: mealTypeFilter === filter.key ? colors.background : colors.text },
                        ]}
                      >
                        {filter.label}
                      </Text>
                    </ScalePressable>
                  ))}
                </RNView>
              </RNView>
            )}

            {/* Tags Filter */}
            {popularTags.length > 0 && (
              <RNView style={styles.section}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>
                  Tags {selectedTags.length > 0 && `(${selectedTags.length} selected)`}
                </Text>
                <RNView style={styles.chipContainer}>
                  {popularTags.map((item) => {
                    const label = formatTagLabel(item.tag);
                    const selected = isTagSelected(item.tag);
                    return (
                      <ScalePressable
                        key={item.tag}
                        onPress={() => toggleTag(item.tag)}
                        accessibilityRole="checkbox"
                        accessibilityLabel={label}
                        accessibilityState={{ selected, checked: selected }}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: selected
                              ? colors.text
                              : colors.backgroundSecondary,
                            borderColor: selected
                              ? colors.text
                              : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: selected ? colors.background : colors.text },
                          ]}
                        >
                          {item.count > 0 ? `${label} (${item.count})` : label}
                        </Text>
                      </ScalePressable>
                    );
                  })}
                </RNView>
              </RNView>
            )}

            {/* Sort Option (for Discover) */}
            {showSortOption && (
              <RNView style={styles.section}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Sort By</Text>
                <RNView style={styles.chipContainer}>
                  {SORT_OPTIONS.map((option) => (
                    <ScalePressable
                      key={option.key}
                      onPress={() => setSortOrder(option.key)}
                      accessibilityLabel={option.label}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: sortOrder === option.key, checked: sortOrder === option.key }}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: sortOrder === option.key 
                            ? colors.text
                            : colors.backgroundSecondary,
                          borderColor: sortOrder === option.key 
                            ? colors.text
                            : colors.border,
                        },
                      ]}
                    >
                      <Ionicons
                        name={option.icon as any}
                        size={16}
                        color={sortOrder === option.key ? colors.background : colors.textMuted}
                      />
                      <Text
                        style={[
                          styles.chipText,
                          { color: sortOrder === option.key ? colors.background : colors.text },
                        ]}
                      >
                        {option.label}
                      </Text>
                    </ScalePressable>
                  ))}
                </RNView>
              </RNView>
            )}

            {/* Hide My Recipes Toggle (for Discover) */}
            {showHideMyRecipes && (
              <RNView style={styles.section}>
                <ScalePressable
                  style={[styles.toggleRow, { borderColor: colors.border }]}
                  onPress={() => setHideMyRecipes(!hideMyRecipes)}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: hideMyRecipes }}
                >
                  <RNView style={styles.toggleLabel}>
                    <Ionicons
                      name={hideMyRecipes ? "eye-off" : "eye-off-outline"}
                      size={20} 
                      color={hideMyRecipes ? colors.text : colors.textMuted}
                    />
                    <Text fitWidth={width - 142} style={[styles.toggleText, { color: colors.text }]}>
                      Hide My Recipes
                    </Text>
                  </RNView>
                  <Ionicons
                    name={hideMyRecipes ? "checkbox" : "square-outline"} 
                    size={24} 
                    color={hideMyRecipes ? colors.text : colors.textMuted}
                  />
                </ScalePressable>
              </RNView>
            )}

            {/* Ownership Filter (for My Recipes) */}
            {showOwnershipFilter && (
              <RNView style={styles.section}>
                <Text style={[styles.sectionTitle, { color: colors.text }]}>Show</Text>
                <RNView style={styles.chipContainer}>
                  {OWNERSHIP_FILTERS.map((filter) => {
                    const isSelected = ownershipFilter === filter.key;
                    return (
                      <ScalePressable
                        key={filter.key}
                        style={[
                          styles.chip,
                          { 
                            backgroundColor: isSelected ? colors.text : colors.backgroundSecondary,
                            borderColor: isSelected ? colors.text : colors.border,
                          }
                        ]}
                        onPress={() => setOwnershipFilter(filter.key)}
                        accessibilityLabel={filter.label}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: isSelected, checked: isSelected }}
                      >
                        <Ionicons
                          name={filter.icon as any} 
                          size={16} 
                          color={isSelected ? colors.background : colors.text}
                        />
                        <Text style={[
                          styles.chipText,
                          { color: isSelected ? colors.background : colors.text }
                        ]}>
                          {filter.label}
                        </Text>
                      </ScalePressable>
                    );
                  })}
                </RNView>
              </RNView>
            )}
          </ScrollView>

          {/* Footer Buttons */}
          <RNView style={[styles.footer, stackFooter && styles.footerStacked]}>
            <ScalePressable
              style={[styles.clearButton, stackFooter && styles.stackedButton, { borderColor: colors.border }]}
              onPress={handleClear}
              accessibilityRole="button"
            >
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.clearButtonText, { color: colors.text }]}>
                Clear All
              </Text>
            </ScalePressable>

            <ScalePressable
              style={[styles.applyButton, stackFooter && styles.stackedButton, { backgroundColor: colors.tint }]}
              onPress={handleApply}
              accessibilityRole="button"
            >
              <Text maxFontSizeMultiplier={PINNED_TEXT_SCALE} style={[styles.applyButtonText, { color: colors.onTint }]}>
                Apply{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </Text>
            </ScalePressable>
          </RNView>
        </RNView>
      </RNView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '80%',
  },
  handleContainer: {
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  title: {
    flexShrink: 1,
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  content: {
    paddingHorizontal: spacing.lg,
  },
  section: {
    marginBottom: spacing.lg,
  },
  sectionTitle: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  chipContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  chip: {
    minHeight: 44,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm + 2,
    borderWidth: 1,
  },
  chipText: {
    lineHeight: 18,
    textAlign: 'center',
    includeFontPadding: false,
    flexShrink: 1,
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  toggleLabel: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  toggleText: {
    flexShrink: 1,
    fontSize: fontSize.md,
    fontWeight: fontWeight.medium,
  },
  footer: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  footerStacked: {
    flexDirection: 'column',
    gap: spacing.sm,
  },
  stackedButton: {
    flex: undefined,
    width: '100%',
  },
  clearButton: {
    flex: 1,
    minHeight: 44,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    textAlign: 'center',
  },
  applyButton: {
    flex: 2,
    minHeight: 44,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyButtonText: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    textAlign: 'center',
  },
});

