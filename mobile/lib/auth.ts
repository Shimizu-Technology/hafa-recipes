export { clerkTokenCache as tokenCache } from './clerk-token-cache';

/**
 * Clerk publishable key - loaded from environment.
 * 
 * To set this up:
 * 1. Go to clerk.com and create an application
 * 2. Get your publishable key from the API Keys section
 * 3. Add to .env file as EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY
 */
export const CLERK_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY || '';

export function getRecipesApiToken(
  getToken: (options: { template: string; skipCache?: boolean }) => Promise<string | null>,
  options?: { skipCache: boolean },
) {
  return getToken({ ...options, template: 'recipe-extractor-public-metadata' });
}
