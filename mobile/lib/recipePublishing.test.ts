import { describe, expect, it } from 'vitest';

import { formatPublishDisclosure, getPublishDisclosure, PUBLISHING_DISCLOSURE_VERSION, PUBLISHING_RULES } from './recipePublishing';

const recipe = (fields: object) => ({ extracted: { title: 'Chicken Kelaguen', components: [] }, ...fields } as any);

describe('recipe publishing disclosure', () => {
  it('keeps the rules someone agrees to, word for word', () => {
    expect(PUBLISHING_DISCLOSURE_VERSION).toBe(1);
    // App Store guideline 1.2: publishing means agreeing to rules against objectionable content.
    expect(PUBLISHING_RULES).toBe('Only publish recipes you have the right to share, and nothing offensive, hateful, sexual or harassing. We remove recipes that break these rules and may suspend accounts that post them. Full terms: hafa-recipes.com/terms');
  });

  it('says what others see and what stays private', () => {
    const disclosure = getPublishDisclosure(recipe({
      thumbnail_url: 'https://example.com/photo.jpg', source_url: 'https://example.com/recipe', extractor_display_name: 'Leon',
    }));
    expect(formatPublishDisclosure(disclosure)).toBe('They’ll see the title, ingredients, steps, recipe notes, photo, source link and your name as “Leon”. Your personal notes stay private. You can make it private again later.');
  });

  it.each([null, '', '  ', ' A chef ', 'Anonymous Chef', 'A Håfa cook', 'private@example.com'])('uses the public-page placeholder for an unnamed cook (%s)', name => {
    const disclosure = getPublishDisclosure(recipe({ extractor_display_name: name }));
    expect(disclosure.contributorName).toBe('A Håfa cook');
    expect(formatPublishDisclosure(disclosure)).toContain('your name as “A Håfa cook”');
  });

  // "photo-upload" is how the server keeps a recipe read from photos.
  it.each(['manual://user-created', 'photo-upload'])('does not claim a photo or a link the recipe does not have (%s)', source_url => {
    const message = formatPublishDisclosure(getPublishDisclosure(recipe({ thumbnail_url: null, source_url })));
    expect(message).not.toContain('photo');
    expect(message).not.toContain('source link');
  });

  it('covers everything a recipe can hold when there is none at hand yet', () => {
    expect(formatPublishDisclosure()).toContain('photo, source link and your contributor name');
  });
});
