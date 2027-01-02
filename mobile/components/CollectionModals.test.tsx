import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ width: 393, height: 852, fontScale: 1 }), 
  Modal: 'Modal', ScrollView: 'ScrollView', TouchableOpacity: 'TouchableOpacity', Pressable: 'Pressable',
  View: 'View', ActivityIndicator: 'ActivityIndicator', KeyboardAvoidingView: 'KeyboardAvoidingView',
  Platform: { OS: 'ios' }, Keyboard: { dismiss: vi.fn() }, StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: 'cook' }) }));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', () => ({ View: 'View', Text: 'Text', Button: 'Button', Input: 'Input', useColors: () => ({}) }));
vi.mock('@/components/Animated', () => ({ SlideUpView: 'SlideUpView', ScalePressable: 'ScalePressable' }));
vi.mock('@/utils/haptics', () => ({ haptics: { light: vi.fn(), success: vi.fn(), error: vi.fn(), selection: vi.fn() } }));
vi.mock('@/hooks/useCollections', () => {
  const mutation = () => ({ mutateAsync: vi.fn(async () => undefined), isPending: false });
  const collections = [{ id: 'a', name: 'Fiesta', recipe_count: 2 }, { id: 'b', name: 'Weeknight', recipe_count: 1 }];
  const inCollections = [{ id: 'a' }];
  return {
    useCollections: () => ({ data: collections, isLoading: false, isError: false, refetch: vi.fn() }),
    useRecipeCollections: () => ({ data: inCollections, isLoading: false, isError: false, refetch: vi.fn() }),
    useAddToCollection: mutation, useRemoveFromCollection: mutation, useCreateCollection: mutation,
  };
});

import AddToCollectionModal from './AddToCollectionModal';
import BulkAddToCollectionModal from './BulkAddToCollectionModal';

it.each([
  ['one recipe', <AddToCollectionModal visible onClose={vi.fn()} recipeId="r" recipeTitle="Red Rice" />],
  ['several recipes', <BulkAddToCollectionModal visible onClose={vi.fn()} recipeIds={['r', 's']} />],
])('lets VoiceOver reach the collections and says which are ticked (%s)', async (_name, modal) => {
  const renderer = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => renderer.render(modal));
  // A touchable around the whole sheet hides everything inside it from VoiceOver and, on iOS, stops
  // its list scrolling when the drag starts on a blank spot. The area that closes it sits beside it.
  const outside = renderer.container.queryAll((node) => node.props.nativeID === 'tap-outside');
  expect(outside).toHaveLength(1);
  expect(outside[0].props.accessible).toBe(false);
  expect(outside[0].children).toHaveLength(0);
  const weeknight = () => renderer.container.queryAll((node) => node.props.accessibilityRole === 'checkbox')[1].props;
  expect(weeknight().accessibilityState.checked).toBe(false);
  await act(async () => weeknight().onPress());
  expect(weeknight().accessibilityState.checked).toBe(true);
  await act(async () => renderer.unmount());
});
