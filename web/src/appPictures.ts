/**
 * The app pictures on the home page. To swap them, put new light and dark PNGs in a folder and run
 * `scripts/app-pictures.sh <folder>`. It overwrites public/images/app and nothing else changes,
 * unless a picture now shows something different: then update its words here too.
 */
export const appPictures = {
  recipe: 'A Chicken Kelaguen recipe in Håfa Recipes, with servings, times, calories, macros and an ingredient checklist',
  library: 'The Håfa Recipes library, with a photo for each saved recipe',
  plan: 'The Plan screen, with saved recipes on Saturday and Sunday',
  review: 'The grocery check, with one list for the meals on Saturday and Sunday',
  cook: 'Cook Mode on step 1 of 4, with a timer running and the amount for that step under it',
  redrice: 'The same card as a CHamoru Red Rice recipe in Håfa Recipes, with a photo, nutrition and ingredients',
};
export type AppPicture = keyof typeof appPictures;
export const pictureWidth = 804;
export const pictureHeight = 1748;
export const pictureSet = (name: AppPicture, theme: 'light' | 'dark') =>
  [480, 640, 804].map((width) => `/images/app/${name}-${theme}-${width}.webp ${width}w`).join(', ');
