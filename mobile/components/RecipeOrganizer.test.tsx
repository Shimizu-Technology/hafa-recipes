import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: vi.fn() },
  Keyboard: { addListener: () => ({ remove: () => undefined }), scheduleLayoutAnimation: () => undefined, isVisible: () => false, dismiss: vi.fn() },
  Modal: 'Modal',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({ TextInput: 'TextInput', TextScaleContext: (await import('react')).createContext(1),
  IconButton: 'IconButton',
  Text: 'Text',
  View: 'ThemedView',
  useColors: () => ({
    background: '#fff',
    backgroundSecondary: '#eee',
    border: '#ddd',
    card: '#fff',
    text: '#111',
    textMuted: '#666',
    textSecondary: '#333',
    tint: '#5DD3B6', onTint: '#00261F',
  }),
}));
vi.mock('@/constants/Colors', () => ({
  layout: { margin: 16, gridGap: 16, section: 32, underHeader: 16 }, 
  fontFamily: { display: 'Fraunces', semibold: 'DMSans_600SemiBold' },
  fontSize: { xs: 11, sm: 13, md: 15, xl: 24 },
  fontWeight: { medium: '500', semibold: '600' },
  radius: { md: 12, lg: 16, full: 999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
}));
vi.mock('./Toast', () => ({ ToastHost: 'ToastHost' }));
vi.mock('./RecipeCollectionsCard', () => ({ RecipeCollectionsCard: 'RecipeCollectionsCard' }));
vi.mock('./RecipeMealPlanCard', () => ({
  RecipeMealPlanCard: 'RecipeMealPlanCard',
  formatMealPlanDate: () => 'Sat, Aug 29',
}));

import { Alert } from 'react-native';
import { RecipeOrganizer } from './RecipeOrganizer';

/** Build isolated organizer props with spies that each test can inspect. */
function organizerProps() {
  return {
    recipeTitle: 'Chicken Kelaguen',
    collections: [{
      id: 'favorites',
      name: 'Favorites',
      emoji: null,
      recipe_count: 1,
      created_at: '2026-08-01T00:00:00Z',
      updated_at: '2026-08-01T00:00:00Z',
    }],
    areCollectionsLoading: false,
    onOpenCollection: vi.fn(),
    onManageCollections: vi.fn(),
    planEntries: [{
      id: 'plan-1',
      recipe_id: 'recipe-1',
      recipe_title: 'Chicken Kelaguen',
      recipe_thumbnail: null,
      date: '2026-08-29',
      meal_type: 'dinner' as const,
      notes: null,
      servings: null,
      created_at: '2026-08-01T00:00:00Z',
    }],
    isPlanLoading: false,
    hasPlanError: false,
    isPlanRetrying: false,
    onOpenPlanDate: vi.fn(),
    onPlanRecipe: vi.fn(),
    onRetryPlan: vi.fn(),
    savedNote: 'Add more lemon next time.',
    isNoteLoading: false,
    isNoteSaving: false,
    onSaveNote: vi.fn().mockResolvedValue(undefined),
  };
}

describe('RecipeOrganizer', () => {
  it.each([
    ['Private note', 'Private note'], ['Collections', 'Collections'], ['Plan', 'Plan'],
  ])('opens the %s sheet from a compact detail row', async (label, sheetTitle) => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<RecipeOrganizer {...organizerProps()} compact />));
      const row = renderer.container.queryAll(node => node.type === 'TouchableOpacity'
        && String(node.props.accessibilityLabel).startsWith(`Open ${label}.`))[0];
      await act(async () => row.props.onPress());
      const openModals = renderer.container.queryAll(node => node.type === 'Modal' && node.props.visible);
      expect(openModals).toHaveLength(1);
      expect(openModals[0].queryAll(node => node.type === 'Text' && node.props.children === sheetTitle).length).toBeGreaterThan(0);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps note save text and its busy label readable on the dark tint', async () => {
    const props = organizerProps();
    const root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => root.render(<RecipeOrganizer {...props} />));
      await act(async () => root.container.queryAll(n => n.props.accessibilityLabel === 'Open Private note. View')[0].props.onPress());
      await act(async () => root.container.queryAll(n => n.props.accessibilityLabel === 'Edit private recipe note')[0].props.onPress());
      const shown = () => root.container.queryAll(n => n.props.accessibilityLabel === 'Save private recipe note')[0]
        .queryAll(n => n.type === 'Text' && n.props.accessible !== false)[0];
      expect(Object.assign({}, ...[shown().props.style].flat(Infinity)).color).toBe('#00261F');
      await act(async () => root.render(<RecipeOrganizer {...props} isNoteSaving />));
      expect(shown().props.children).toBe('Saving…');
      expect(Object.assign({}, ...[shown().props.style].flat(Infinity)).color).toBe('#00261F');
    } finally { await act(async () => root.unmount()); }
  });

  it('sizes Save note for "Saving…" before the tap, so Cancel stays put (UI-07)', async () => {
    const root = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => root.render(<RecipeOrganizer {...organizerProps()} />));
      await act(async () => root.container.queryAll(n => n.props.accessibilityLabel === 'Open Private note. View')[0].props.onPress());
      await act(async () => root.container.queryAll(n => n.props.accessibilityLabel === 'Edit private recipe note')[0].props.onPress());
      const save = root.container.queryAll(n => n.props.accessibilityLabel === 'Save private recipe note')[0];
      const sizers = save.queryAll(n => n.type === 'Text' && n.props.accessible === false).map(n => n.props.children);
      expect(sizers).toEqual(['Save note', 'Saving…']);
      expect(save.queryAll(n => n.type === 'ActivityIndicator')).toHaveLength(0);
    } finally { await act(async () => root.unmount()); }
  });

  it('summarizes all three private tools without expanding them inline', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => renderer.render(React.createElement(RecipeOrganizer, organizerProps())));

      for (const label of [
        'Open Collections. 1 collection',
        'Open Plan. Sat, Aug 29',
        'Open Private note. View',
      ]) {
        expect(renderer.container.queryAll(
          (instance) => instance.props.accessibilityLabel === label,
        )).toHaveLength(1);
      }
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'Modal' && instance.props.visible,
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('opens connected collection details and closes before following a link', async () => {
    const props = organizerProps();
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => renderer.render(React.createElement(RecipeOrganizer, props)));
      const openCollections = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Open Collections. 1 collection',
      )[0];
      await act(async () => openCollections.props.onPress());

      const card = renderer.container.queryAll(
        (instance) => instance.type === 'RecipeCollectionsCard',
      )[0];
      await act(async () => card.props.onOpenCollection('favorites'));
      expect(props.onOpenCollection).toHaveBeenCalledWith('favorites');
      expect(renderer.container.queryAll((instance) => instance.type === 'Modal' && instance.props.visible)).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('edits and saves a trimmed private note inside the sheet', async () => {
    const props = organizerProps();
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => renderer.render(React.createElement(RecipeOrganizer, props)));
      const openNotes = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Open Private note. View',
      )[0];
      await act(async () => openNotes.props.onPress());
      const editNote = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Edit private recipe note',
      )[0];
      await act(async () => editNote.props.onPress());

      const input = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Private recipe note',
      )[0];
      await act(async () => input.props.onChangeText('  Use calamansi instead.  '));
      const save = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Save private recipe note',
      )[0];
      await act(async () => save.props.onPress());

      expect(props.onSaveNote).toHaveBeenCalledWith('Use calamansi instead.');
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Private recipe note',
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('stops a long note’s field where the buttons still fit, so the line being typed stays in view', async () => {
    const root = createRoot({ textComponentTypes: ['Text'] });
    const find = (match: (node: any) => boolean) => root.container.queryAll(match)[0];
    const layout = (node: any, sizes: { y?: number; height?: number }) => act(async () => node.props.onLayout({ nativeEvent: { layout: sizes } }));
    const limit = () => Object.assign({}, ...[find(node => node.type === 'TextInput').props.style].flat(Infinity).filter(Boolean)).maxHeight;
    try {
      await act(async () => root.render(<RecipeOrganizer {...organizerProps()} />));
      await act(async () => find(node => node.props.accessibilityLabel === 'Open Private note. View').props.onPress());
      await act(async () => find(node => node.props.accessibilityLabel === 'Edit private recipe note').props.onPress());
      expect(limit()).toBeUndefined();
      await layout(find(node => node.type === 'ScrollView' && node.props.onLayout), { height: 600 });
      await layout(find(node => node.type === 'TextInput'), { y: 80 });
      const before = limit();
      await layout(find(node => node.type === 'View' && node.props.onLayout), { height: 44 });
      expect(limit()).toBe(before - 44);
      expect(limit()).toBeLessThan(600 - 80 - 44);
      await layout(find(node => node.type === 'ScrollView' && node.props.onLayout), { height: 100 });
      expect(limit()).toBe(76);
    } finally { await act(async () => root.unmount()); }
  });

  it('asks before words that aren’t saved are closed, swiped or cancelled away', async () => {
    const props = organizerProps(), alert = vi.mocked(Alert.alert);
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const find = (label: string) => renderer.container.queryAll(node => node.props.accessibilityLabel === label)[0];
    const sheet = () => renderer.container.queryAll(node => node.type === 'Modal')[0].props;
    const choose = (text: string) => act(async () => alert.mock.lastCall![2]!.find(one => one.text === text)!.onPress?.());
    try {
      await act(async () => renderer.render(<RecipeOrganizer {...props} />));
      await act(async () => find('Open Private note. View').props.onPress());
      await act(async () => find('Edit private recipe note').props.onPress());
      // Nothing typed yet, so there is nothing to ask about.
      expect(sheet().allowSwipeDismissal).toBe(true);
      await act(async () => find('Private recipe note').props.onChangeText('Half the sugar'));
      expect(sheet().allowSwipeDismissal).toBe(false);
      alert.mockClear();
      for (const leave of [() => find('Close recipe organizer').props.onPress(), () => sheet().onRequestClose(), () => find('Cancel note editing').props.onPress()]) {
        await act(async () => leave());
        await choose('Keep writing');
        expect(find('Private recipe note').props.value).toBe('Half the sugar');
      }
      expect(alert).toHaveBeenCalledTimes(3);
      props.onSaveNote.mockRejectedValueOnce(new Error('offline'));
      await act(async () => find('Close recipe organizer').props.onPress());
      await choose('Save note');
      expect(sheet().visible).toBe(true);
      expect(find('Private recipe note').props.value).toBe('Half the sugar');
      await act(async () => find('Close recipe organizer').props.onPress());
      await choose('Save note');
      expect(props.onSaveNote).toHaveBeenLastCalledWith('Half the sugar');
      expect(sheet().visible).toBe(false);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('deletes a saved note only after asking, and offers it only when there is one', async () => {
    const onDeleteNote = vi.fn().mockResolvedValue(undefined), alert = vi.mocked(Alert.alert);
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const remove = () => renderer.container.queryAll(node => node.props.accessibilityLabel === 'Delete private recipe note');
    const draw = (savedNote: string) => act(async () => renderer.render(<RecipeOrganizer {...organizerProps()} savedNote={savedNote} onDeleteNote={onDeleteNote} compact />));
    try {
      await draw('Add more lemon next time.');
      await act(async () => renderer.container.queryAll(node => String(node.props.accessibilityLabel).startsWith('Open Private note.'))[0].props.onPress());
      alert.mockClear();
      await act(async () => remove()[0].props.onPress());
      expect(onDeleteNote).not.toHaveBeenCalled();
      await act(async () => alert.mock.lastCall![2]!.find(one => one.text === 'Delete note')!.onPress!());
      expect(onDeleteNote).toHaveBeenCalledOnce();
      await draw('');
      expect(remove()).toHaveLength(0);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('shows its messages above the sheet, and locks Edit while a delete is running', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    try {
      await act(async () => renderer.render(<RecipeOrganizer {...organizerProps()} savedNote="More lemon." isNoteSaving onDeleteNote={vi.fn()} compact />));
      await act(async () => renderer.container.queryAll(node => String(node.props.accessibilityLabel).startsWith('Open Private note.'))[0].props.onPress());
      // The screen's own host still announces them, so this one stays quiet.
      expect(renderer.container.queryAll(node => node.type === 'ToastHost').map(node => node.props.announce)).toEqual([false]);
      for (const label of ['Edit private recipe note', 'Delete private recipe note'])
        expect(renderer.container.queryAll(node => node.props.accessibilityLabel === label)[0].props.disabled).toBe(true);
    } finally { await act(async () => renderer.unmount()); }
  });

  it('keeps an unsaved draft open when saving fails', async () => {
    const props = organizerProps();
    props.onSaveNote.mockRejectedValueOnce(new Error('Network unavailable'));
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => renderer.render(React.createElement(RecipeOrganizer, props)));
      const openNotes = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Open Private note. View',
      )[0];
      await act(async () => openNotes.props.onPress());
      const editNote = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Edit private recipe note',
      )[0];
      await act(async () => editNote.props.onPress());

      const input = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Private recipe note',
      )[0];
      await act(async () => input.props.onChangeText('Keep this draft'));
      const save = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Save private recipe note',
      )[0];
      await act(async () => save.props.onPress());

      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Private recipe note',
      )[0].props.value).toBe('Keep this draft');
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('locks draft and dismissal controls until a save finishes', async () => {
    const props = organizerProps();
    let finishSave: (() => void) | undefined;
    props.onSaveNote.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishSave = resolve;
    }));
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => renderer.render(React.createElement(RecipeOrganizer, props)));
      await act(async () => renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Open Private note. View',
      )[0].props.onPress());
      await act(async () => renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Edit private recipe note',
      )[0].props.onPress());

      const save = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Save private recipe note',
      )[0];
      await act(async () => {
        void save.props.onPress();
        await Promise.resolve();
      });

      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Private recipe note',
      )[0].props.editable).toBe(false);
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Cancel note editing',
      )[0].props.disabled).toBe(true);
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Close recipe organizer',
      )[0].props.disabled).toBe(true);

      await act(async () => {
        finishSave?.();
        await Promise.resolve();
      });
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});
