export interface RecipeVisibilityPresentation {
  label: string;
  value: 'On' | 'Off' | 'Under review';
  subtitle: string;
  accessibilityHint: string;
  alertTitle: string;
  alertMessage: string;
}

/**
 * Describe the saved visibility without overstating moderation-gated Discover access.
 */
export function getRecipeVisibilityPresentation(
  isPublic: boolean,
  moderationStatus: string | null | undefined,
): RecipeVisibilityPresentation {
  if (!isPublic) {
    return {
      label: 'Private recipe',
      value: 'Off',
      subtitle: 'Only you can see it · Tap to publish',
      accessibilityHint: 'Tap to publish in Discover',
      alertTitle: 'Recipe is private',
      alertMessage: 'Only you can open this recipe now. People who saved it can’t, and links you’ve sent stop opening. Previews already in chats may still show the title and photo.',
    };
  }

  if (moderationStatus === 'hidden') {
    return {
      label: 'Public — under review',
      value: 'Under review',
      subtitle: 'Hidden from Discover · Tap to make private',
      accessibilityHint:
        'A moderation hold is hiding this public recipe. Tap to make private.',
      alertTitle: 'Saved as public — under review',
      alertMessage:
        'This recipe will not appear in Discover while a moderation hold is active.',
    };
  }

  return {
    label: 'Public in Discover',
    value: 'On',
    subtitle: 'Anyone can find it · Tap to make private',
    accessibilityHint: 'Tap to make private',
    alertTitle: 'Published to Discover',
    alertMessage: 'Anyone can now find and open this recipe in Discover.',
  };
}
