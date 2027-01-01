import { describe, expect, it } from 'vitest';

import { hasOcrNutrition, OCR_PUBLISH_DISCLOSURE } from './ocrReview';
import { formatPublishDisclosure } from './recipePublishing';

describe('OCR review helpers', () => {
  it('detects nutrition only in the canonical per-serving object', () => {
    const legacyRootNutrition = { nutrition: { calories: 220 } } as unknown as Parameters<
      typeof hasOcrNutrition
    >[0];

    expect(hasOcrNutrition({ nutrition: { perServing: { calories: 220 } } })).toBe(true);
    expect(hasOcrNutrition({ nutrition: { perServing: {} } })).toBe(false);
    expect(hasOcrNutrition(legacyRootNutrition)).toBe(false);
  });

  it('does not claim transient source screenshots are published as recipe photos', () => {
    expect(formatPublishDisclosure(OCR_PUBLISH_DISCLOSURE)).not.toContain('photo');
  });
});
