export const appStore = 'https://apps.apple.com/us/app/recipe-extractor-gu/id6755892896';
export const origin = 'https://hafa-recipes.com';

export type PagePath = '/' | '/support' | '/privacy' | '/terms' | '/delete-account';

/** What a search result or a shared link shows for each address. The build writes these into each page's HTML. */
export const pages: Record<PagePath, { title: string; description: string }> = {
  '/': {
    title: 'Håfa Recipes: Recipes worth keeping',
    description: 'Save a recipe from TikTok, Instagram, YouTube, a website or a family card. Then plan it, shop for it and cook it.',
  },
  '/support': {
    title: 'Support | Håfa Recipes',
    description: 'Get help with Håfa Recipes: supported videos and websites, scanning recipe cards, who can see your recipes, offline use and how to reach us.',
  },
  '/privacy': {
    title: 'Privacy Policy | Håfa Recipes',
    description: 'How Håfa Recipes collects, uses, and safeguards your information when you use our mobile application and website.',
  },
  '/terms': {
    title: 'Terms of Use | Håfa Recipes',
    description: 'The terms that cover your use of the Håfa Recipes app and website, made by Shimizu Technology in Guam.',
  },
  '/delete-account': {
    title: 'Delete your account | Håfa Recipes',
    description: 'How to delete your Håfa Recipes account and its associated data, in the app or by email if you no longer have it installed.',
  },
};

/** What any other address shows. Netlify serves it as 404.html. */
export const notFound = { title: 'Page not found | Håfa Recipes', description: 'There’s nothing at this address.' };
export type Page = PagePath | '/404';

/** The page the dev server shows for an address. On the real site Netlify picks the file. */
export function pageFor(pathname: string): Page {
  const path = pathname.replace(/\/+$/, '').replace(/\.html$/, '') || '/';
  return path === '/index' ? '/' : Object.hasOwn(pages, path) ? (path as PagePath) : '/404';
}
