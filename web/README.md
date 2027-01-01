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

## Dish photos

The four dishes on the home page are real photos from Wikimedia Commons under
[CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Each is cropped to a square, resized and saved as WebP
(320 and 640 wide) in `public/images/dishes`. The licence asks for the credit line under them, so keep it with the photos.

| File | What's in it | By | Photo |
| --- | --- | --- | --- |
| `kelaguen` | Kelaguen with titiyas, from a CHamoru sampler plate | Janine (geishabot on Flickr) | [Chamorro sampler (46480092422)](https://commons.wikimedia.org/wiki/File:Chamorro_sampler_(46480092422).jpg) |
| `red-rice` | Red rice and barbecued ribs at a restaurant in Guam | Daniel Ramirez | [Eating at Terry's in Guam (49331976971)](https://commons.wikimedia.org/wiki/File:Eating_at_Terry%27s_in_Guam_(49331976971).jpg) |
| `finadenne` | Fina'denne' with white rice | Janine (geishabot on Flickr) | [Must have fina'denne! (3914403469)](https://commons.wikimedia.org/wiki/File:Must_have_fina%27denne!_(3914403469).jpg) |
| `barbecue` | CHamoru barbecued meat with fried rice | Janine (geishabot on Flickr) | [Chamorro bbq meat & fried rice plate (3914403609)](https://commons.wikimedia.org/wiki/File:Chamorro_bbq_meat_%26_fried_rice_plate_(3914403609).jpg) |

Fonts are in `public/fonts` under the SIL Open Font License.

## Deployment

The site is deployed on Netlify. `netlify.toml` configures the Vite build, SPA fallback routing, and security headers.
