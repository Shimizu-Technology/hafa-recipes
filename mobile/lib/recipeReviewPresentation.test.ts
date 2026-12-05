import { describe, expect, it } from 'vitest';

import {
  canShowRecipePrimaryAction,
  canOpenRecipeOriginal,
  countUsableInstructions,
  getCookDraftPresentation,
  getLinkedSiteAttribution,
  getLinkedSiteDomain,
  getMissingQuantityLabel,
  getRecipeReviewDetails,
  getRecipeReviewLabel,
  isRecipeOwner,
} from './recipeReviewPresentation';

describe('recipe review presentation', () => {
  it('uses source-incomplete language instead of blocked language', () => {
    const label = getRecipeReviewLabel('source_incomplete');

    expect(label).toContain('Source incomplete');
    expect(label?.toLowerCase()).not.toContain('blocked');
  });

  it('keeps an incomplete recipe usable when it has instructions', () => {
    const presentation = getCookDraftPresentation('source_incomplete', 2);

    expect(presentation.canCook).toBe(true);
    expect(presentation.buttonLabel).toBe('Cook with draft');
  });

  it('routes a source-only draft toward manual completion', () => {
    const presentation = getCookDraftPresentation('source_incomplete', 0);

    expect(presentation.canCook).toBe(false);
    expect(presentation.buttonLabel).toBe('Add instructions to cook');
  });

  it('does not treat null sentinels as cookable instructions', () => {
    expect(countUsableInstructions([
      { steps: [null, '', 'null', '  none  ', 'Simmer the rice.'] },
    ])).toBe(1);
    expect(countUsableInstructions([{ steps: ['unknown'] }])).toBe(0);
  });

  it('hides an unusable edit-oriented action from non-owners', () => {
    expect(canShowRecipePrimaryAction(false, false)).toBe(false);
    expect(canShowRecipePrimaryAction(false, true)).toBe(true);
    expect(canShowRecipePrimaryAction(true, false)).toBe(true);
  });

  it('keeps ready and legacy recipes on the normal cooking path', () => {
    expect(getCookDraftPresentation('ready', 1).buttonLabel).toBe('Start Cooking');
    expect(getCookDraftPresentation(null, 1).buttonLabel).toBe('Start Cooking');
  });

  it('does not interrupt cooking for an advisory uncertainty', () => {
    expect(getCookDraftPresentation('needs_review', 3)).toMatchObject({
      canCook: true, buttonLabel: 'Start Cooking', alertTitle: null, alertMessage: null,
    });
    expect(getRecipeReviewDetails('ready', 0, null)).toBeNull();
  });

  it('labels a genuinely missing imported amount without inventing to taste', () => {
    expect(getMissingQuantityLabel('needs_review', { name: 'soy sauce' })).toBe(
      'Amount not stated',
    );
    expect(getMissingQuantityLabel('needs_review', { name: 'salt to taste' })).toBeNull();
    expect(getMissingQuantityLabel('needs_review', { name: 'soy sauce', quantity: 'null' })).toBe(
      'Amount not stated',
    );
    expect(getMissingQuantityLabel('needs_review', { name: 'soy sauce', unit: 'tablespoon' })).toBe(
      'Amount not stated',
    );
    expect(getMissingQuantityLabel('needs_review', { name: 'salt', unit: 'to taste' })).toBeNull();
    expect(getMissingQuantityLabel('ready', { name: 'water' })).toBe(
      'Amount not stated',
    );
    expect(getMissingQuantityLabel(null, { name: 'achiote water' })).toBe(
      'Amount not stated',
    );
  });

  it('turns owner evidence into a precise amount-review action', () => {
    expect(getRecipeReviewDetails('needs_review', 3, {
      source: {
        modalities: ['audio_transcript', 'video_frames'],
        frames: [
          { timestampSeconds: 0 },
          { timestampSeconds: 15 },
          { timestampSeconds: 65 },
          { timestampSeconds: 90 },
          { timestampSeconds: 120 },
        ],
      },
      assessment: { missingQuantityCount: 2 },
    })).toEqual({
      actionLabel: 'Check details',
      heading: 'Some amounts need a check',
      message: 'Checking is optional.',
      missingQuantityCount: 2,
      sourceSummary: 'Checked spoken audio and video frames at 0:00, 0:15, 1:05, 1:30, +1 more.',
    });
  });

  it('does not reopen an accepted missing amount when other review work remains', () => {
    expect(getRecipeReviewDetails('needs_review', 1, {
      assessment: {
        missingQuantityCount: 1,
        unresolvedMissingQuantityCount: 0,
      },
    })).toMatchObject({
      actionLabel: 'Check details',
      heading: 'Some details may need a check',
      missingQuantityCount: 0,
    });
  });

  it('flags amounts for review when unstated amounts carry optional AI estimates', () => {
    expect(getRecipeReviewDetails('needs_review', 1, {
      assessment: {
        missingQuantityCount: 0,
        unresolvedMissingQuantityCount: 0,
        issues: [
          {
            code: 'estimated_quantity',
            path: 'components.0.ingredients.1.quantity',
            message: 'AI estimated this amount from the recipe context.',
          },
        ],
      },
    })).toMatchObject({
      actionLabel: 'Check details',
      heading: 'Some amounts need a check',
    });
  });

  it('makes an incomplete source an add-details task without invented evidence', () => {
    expect(getRecipeReviewDetails('source_incomplete', 1, null)).toMatchObject({
      actionLabel: 'Add missing details',
      heading: 'Saved as a draft',
      sourceSummary: null,
    });
    expect(getRecipeReviewDetails('ready', 0, null)).toBeNull();
  });

  it('uses the stable API ownership verdict when Clerk and application IDs differ', () => {
    expect(isRecipeOwner({ is_owner: true })).toBe(true);
    expect(isRecipeOwner({ is_owner: false })).toBe(false);
  });

  it('offers the original only for a web source, not a photo marker', () => {
    expect(canOpenRecipeOriginal('https://www.tiktok.com/@cook/video/123')).toBe(true);
    expect(canOpenRecipeOriginal('photo-upload')).toBe(false);
    expect(canOpenRecipeOriginal('manual://user-created')).toBe(false);
  });

  it('extracts and formats linked-site attribution and falls back cleanly when absent or invalid', () => {
    const withSite = {
      source: {
        modalities: ['metadata', 'audio_transcript', 'linked_site'],
        linkedSite: { domain: 'www.BudgetBytes.com.' },
      },
      assessment: { missingQuantityCount: 1 },
    };
    expect(getLinkedSiteDomain(withSite)).toBe('budgetbytes.com');
    expect(getLinkedSiteAttribution(withSite)).toBe('Amounts filled from budgetbytes.com');
    expect(getRecipeReviewDetails('needs_review', 1, withSite)?.sourceSummary).toBe(
      'Checked caption and post details, spoken audio, and linked recipe site (budgetbytes.com).',
    );

    // Absent attribution (older API responses or posts without a linked site).
    expect(getLinkedSiteDomain(null)).toBeNull();
    expect(getLinkedSiteDomain(undefined)).toBeNull();
    expect(getLinkedSiteDomain({ source: { modalities: ['metadata'] } })).toBeNull();
    expect(getLinkedSiteAttribution({ source: { modalities: ['metadata'] } })).toBeNull();
    expect(getRecipeReviewDetails('needs_review', 1, {
      source: { modalities: ['metadata', 'linked_site'] },
      assessment: { missingQuantityCount: 1 },
    })?.sourceSummary).toBe('Checked caption and post details and linked recipe site.');

    // Malformed / non-domain provenance values are ignored safely.
    expect(getLinkedSiteDomain({ source: { linkedSite: { domain: 'https://evil.test/path' } } })).toBeNull();
    expect(getLinkedSiteDomain({ source: { linkedSite: { domain: 'localhost' } } })).toBeNull();
    expect(getLinkedSiteDomain({ source: { linkedSite: { domain: 'not a domain' } } })).toBeNull();
  });
});
