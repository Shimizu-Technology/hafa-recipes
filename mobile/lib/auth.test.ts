import { expect, it, vi } from 'vitest';

vi.mock('./clerk-token-cache', () => ({ clerkTokenCache: undefined }));

import { getRecipesApiToken } from './auth';

it('keeps the Recipes template when the root token getter refreshes', async () => {
  const getToken = vi.fn().mockResolvedValue('fresh-token');
  await expect(getRecipesApiToken(getToken, { skipCache: true })).resolves.toBe('fresh-token');
  expect(getToken).toHaveBeenCalledExactlyOnceWith({
    template: 'recipe-extractor-public-metadata',
    skipCache: true,
  });
});
