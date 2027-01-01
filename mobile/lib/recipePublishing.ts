import type { Recipe } from '@/types/recipe';

export const PUBLISHING_DISCLOSURE_VERSION = 1;

/** The rules someone agrees to once (App Store guideline 1.2). Changing them needs a new version above. */
export const PUBLISHING_RULES =
  'Only publish recipes you have the right to share, and nothing offensive, hateful, sexual or harassing. We remove recipes that break these rules and may suspend accounts that post them. Full terms: hafa-recipes.com/terms';

export interface PublishingDisclosureStatus {
  current_version: number;
  accepted_version: number;
  requires_acceptance: boolean;
}

export interface PublishDisclosure {
  hasPhoto: boolean;
  hasSourceLink: boolean;
  /** The name shown with it, or null when the screen doesn't know it yet. */
  contributorName: string | null;
}

export function getPublishDisclosure(recipe: Recipe): PublishDisclosure {
  const name = recipe.extractor_display_name?.trim() || '';
  const hasName = name && !['a chef', 'anonymous chef', 'a håfa cook'].includes(name.toLowerCase()) && !name.includes('@');
  return {
    hasPhoto: Boolean(recipe.thumbnail_url),
    hasSourceLink: Boolean(recipe.source_url && !recipe.source_url.startsWith('manual://')),
    contributorName: hasName ? name : 'A Håfa cook',
  };
}

/** What others see and what stays private, said once. Without a recipe at hand it covers everything one can hold. */
export function formatPublishDisclosure({ hasPhoto, hasSourceLink, contributorName }: PublishDisclosure = { hasPhoto: true, hasSourceLink: true, contributorName: null }): string {
  const seen = ['the title', 'ingredients', 'steps', 'recipe notes', hasPhoto && 'photo', hasSourceLink && 'source link'].filter(Boolean);
  const name = contributorName ? `your name as “${contributorName}”` : 'your contributor name';
  return `They’ll see ${seen.join(', ')} and ${name}. Your personal notes stay private. You can make it private again later.`;
}
