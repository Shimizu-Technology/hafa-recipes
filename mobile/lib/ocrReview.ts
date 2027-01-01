import type { PublishDisclosure } from './recipePublishing';

type OcrNutrition = {
  perServing?: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat', number | null>>;
};

type OcrRecipePreview = {
  nutrition?: OcrNutrition;
};

/** Report whether OCR returned at least one usable canonical per-serving value. */
export function hasOcrNutrition(recipe: OcrRecipePreview | null | undefined): boolean {
  const perServing = recipe?.nutrition?.perServing;
  return ['calories', 'protein', 'carbs', 'fat'].some((field) => {
    const value = perServing?.[field as keyof typeof perServing];
    return typeof value === 'number' && Number.isFinite(value);
  });
}

/** Capture images are only read, never saved as the recipe's photo. */
export const OCR_PUBLISH_DISCLOSURE: PublishDisclosure = { hasPhoto: false, hasSourceLink: false, contributorName: null };
