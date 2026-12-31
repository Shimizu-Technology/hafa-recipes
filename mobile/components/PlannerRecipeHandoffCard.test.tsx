import React from 'react';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const phone = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', () => ({
  useWindowDimensions: () => phone,
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  StyleSheet: { create: (styles: unknown) => styles },
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('@/components/Themed', async () => ({
  TextScaleContext: (await import('react')).createContext(1),
  Text: 'Text',
  useColors: () => ({
    backgroundSecondary: '#fff',
    text: '#111',
    textMuted: '#666',
    tint: '#b44',
    warning: '#b70',
  }),
}));
vi.mock('@/constants/Colors', () => ({
  fontSize: { xs: 12, sm: 14, md: 16 },
  fontWeight: { medium: '500', semibold: '600', bold: '700' },
  radius: { full: 999, md: 12, lg: 16 },
  spacing: { sm: 8, md: 16, lg: 24 },
}));

import { PlannerRecipeHandoffCard } from './PlannerRecipeHandoffCard';

function textNodes(renderer: ReturnType<typeof createRoot>) {
  return renderer.container.queryAll((instance) => instance.type === 'Text');
}

describe('PlannerRecipeHandoffCard', () => {
  it("gives the title the photo's width, and every line it needs, at the largest text sizes", async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });
    const page = () => React.createElement(PlannerRecipeHandoffCard, {
      title: 'Chicken Kelaguen', isLoading: false, hasError: false, isRetrying: false, onRetry: vi.fn(), onDismiss: vi.fn(),
    });
    const photo = () => renderer.container.queryAll((node) => node.props.accessibilityLabel === 'Recipe thumbnail unavailable');
    const title = () => textNodes(renderer).find((text) => text.props.children === 'Chicken Kelaguen')!;
    try {
      await act(async () => renderer.render(page()));
      expect(photo().length).toBeGreaterThan(0);
      expect(title().props.numberOfLines).toBe(2);
      phone.fontScale = 3.1;
      await act(async () => renderer.render(page()));
      expect(photo()).toHaveLength(0);
      expect(title().props.numberOfLines).toBeUndefined();
    } finally { phone.fontScale = 1; await act(async () => renderer.unmount()); }
  });

  it('shows a loading state while the recipe or authentication is resolving', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          isLoading: true,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      expect(textNodes(renderer).some(
        (text) => text.props.children === 'Loading recipe to plan...',
      )).toBe(true);
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'ActivityIndicator',
      )).toHaveLength(1);
      expect(textNodes(renderer).some(
        (text) => text.props.children === "We couldn't load this recipe.",
      )).toBe(false);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('shows the authoritative recipe and lets the user dismiss the handoff', async () => {
    const onDismiss = vi.fn();
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          title: 'Chicken Kelaguen',
          thumbnailUrl: 'https://example.com/kelaguen.jpg',
          isLoading: false,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss,
        }));
      });

      expect(textNodes(renderer).some((text) => text.props.children === 'Chicken Kelaguen')).toBe(true);
      const thumbnail = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Chicken Kelaguen thumbnail',
      )[0];
      expect(thumbnail.props.accessible).toBe(true);
      expect(thumbnail.props.accessibilityRole).toBe('image');
      expect(thumbnail.props.accessibilityLabel).toBe('Chicken Kelaguen thumbnail');
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'ExpoImage',
      )).toHaveLength(1);
      const dismiss = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Stop planning this recipe');
      await act(async () => dismiss!.props.onPress());
      expect(onDismiss).toHaveBeenCalledOnce();
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('announces a whitespace-only thumbnail as unavailable', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          title: 'Chicken Kelaguen',
          thumbnailUrl: '   ',
          isLoading: false,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Recipe thumbnail unavailable',
      )).toHaveLength(1);
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'ExpoImage',
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('keeps draft readiness visible while allowing planning to continue', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          title: 'Chicken Kelaguen',
          thumbnailUrl: null,
          reviewState: 'needs_review',
          isLoading: false,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      expect(textNodes(renderer).some((text) => text.props.children === 'Some details uncertain')).toBe(true);
      expect(textNodes(renderer).some(
        (text) => text.props.children === 'You can plan this now. Uncertain details stay marked.',
      )).toBe(true);
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Some recipe details are uncertain',
      )).toHaveLength(1);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('identifies source-incomplete handoffs without blocking planning', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          title: 'Red Rice',
          thumbnailUrl: null,
          reviewState: 'source_incomplete',
          isLoading: false,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      expect(textNodes(renderer).some((text) => text.props.children === 'Needs details')).toBe(true);
      expect(renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Recipe needs source details',
      )).toHaveLength(1);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each(['ready', undefined] as const)(
    'hides readiness UI for %s handoffs',
    async (reviewState) => {
      const renderer = createRoot({ textComponentTypes: ['Text'] });

      try {
        await act(async () => {
          renderer.render(React.createElement(PlannerRecipeHandoffCard, {
            title: 'Finished Recipe',
            thumbnailUrl: null,
            reviewState,
            isLoading: false,
            hasError: false,
            isRetrying: false,
            onRetry: vi.fn(),
            onDismiss: vi.fn(),
          }));
        });

        expect(textNodes(renderer).some(
          (text) => text.props.children === 'Choose a day, then tap a meal slot.',
        )).toBe(true);
        expect(renderer.container.queryAll(
          (instance) => instance.props.accessibilityLabel?.startsWith('Recipe needs'),
        )).toHaveLength(0);
      } finally {
        await act(async () => renderer.unmount());
      }
    },
  );

  it('shows an accessible fallback when the loaded recipe has no thumbnail', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          title: 'Red Rice',
          thumbnailUrl: null,
          isLoading: false,
          hasError: false,
          isRetrying: false,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      const fallback = renderer.container.queryAll(
        (instance) => instance.props.accessibilityLabel === 'Recipe thumbnail unavailable',
      );
      expect(fallback).toHaveLength(1);
      expect(fallback[0].props.accessible).toBe(true);
      expect(fallback[0].props.accessibilityRole).toBe('image');
      expect(renderer.container.queryAll(
        (instance) => instance.type === 'ExpoImage',
      )).toHaveLength(0);
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('offers retry or dismissal when the recipe cannot be loaded', async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          isLoading: false,
          hasError: true,
          isRetrying: false,
          onRetry,
          onDismiss,
        }));
      });

      const buttons = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      );
      await act(async () => buttons.find(
        (button) => button.props.accessibilityLabel === 'Retry recipe load',
      )!.props.onPress());
      await act(async () => buttons.find(
        (button) => button.props.accessibilityLabel === 'Choose a different recipe',
      )!.props.onPress());

      expect(onRetry).toHaveBeenCalledOnce();
      expect(onDismiss).toHaveBeenCalledOnce();
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('disables retry and announces progress while refetching', async () => {
    const renderer = createRoot({ textComponentTypes: ['Text'] });

    try {
      await act(async () => {
        renderer.render(React.createElement(PlannerRecipeHandoffCard, {
          isLoading: false,
          hasError: true,
          isRetrying: true,
          onRetry: vi.fn(),
          onDismiss: vi.fn(),
        }));
      });

      const retry = renderer.container.queryAll(
        (instance) => instance.type === 'TouchableOpacity',
      ).find((button) => button.props.accessibilityLabel === 'Retrying recipe load');
      expect(retry?.props.disabled).toBe(true);
      expect(retry?.props.accessibilityState).toEqual({ busy: true, disabled: true });
      expect(textNodes(renderer).some((text) => text.props.children === 'Retrying...')).toBe(true);
    } finally {
      await act(async () => renderer.unmount());
    }
  });
});
