# Håfa Recipes Website

Marketing, support, and privacy-policy site for Håfa Recipes.

## Development

```bash
npm install
npm run dev
```

## Checks

```bash
npm run lint
npm test
npm run build
```

`npm run build` writes one HTML file per address, with its words, title, description and link
preview already in it (`scripts/prerender.mjs`). Add a page in `src/site.ts` and `src/App.tsx`.

## App pictures

The home page shows six app screens, each in light and dark. To swap them, put the new PNGs in a
folder (`recipe-light.png`, `recipe-dark.png`, and the same for `library`, `plan`, `review`, `cook`
and `redrice`) and run:

```bash
scripts/app-pictures.sh <folder>
```

It overwrites `public/images/app`. Their alt text is in `src/appPictures.ts`. The link preview,
`public/images/link-preview.jpg` (1200 x 630), also shows the recipe and library screens, so retake
it at the same time.

Fonts are in `public/fonts` under the SIL Open Font License.

## Deployment

The site is deployed on Netlify. `netlify.toml` configures the Vite build, SPA fallback routing, and security headers.
