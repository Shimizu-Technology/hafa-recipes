# Recipe Extractor

React Native app that transforms cooking videos, recipe websites, and recipe photos into structured recipes using AI.

**Supported Sources:** TikTok, YouTube, Instagram, recipe websites, handwritten/printed recipe cards

## Quick Start

Use Node.js 22.13 or newer. Native features such as the share extension require
a development build; Expo Go is not the supported runtime for this app. The
current Clerk native SDK sets the minimum supported iOS version to 17.0.
The interactive grocery widget also requires iOS 17. Existing App Store users
on iOS 15 or 16 cannot install the current release.

```bash
# From the repository root, install dependencies and create the isolated database
./scripts/setup-dev.sh
# Then add your Clerk development publishable key to mobile/.env.local

# Start the API, website, and Expo dev server together
./scripts/dev.sh

# Complete repository checks
./scripts/check.sh
```

Run `npx expo run:ios` once to generate and install the iOS development build,
then use `npm start` for subsequent Metro sessions.

## Environment Variables

```bash
# Clerk Auth (required)
EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
EXPO_PUBLIC_CLERK_ENVIRONMENT=development
EXPO_PUBLIC_APP_ENV=development
# `external` keeps source links but disables in-app YouTube/TikTok players
EXPO_PUBLIC_SOURCE_PLAYBACK_MODE=embedded
# Usually auto-detected; set only if the simulator/device cannot find the host
# EXPO_PUBLIC_API_BASE_URL=http://localhost:8000

# Sentry Error Monitoring (optional but recommended for production)
EXPO_PUBLIC_SENTRY_DSN=https://xxx@xxx.ingest.sentry.io/xxx

# Anonymous Recipes usage analytics (optional, production only)
EXPO_PUBLIC_POSTHOG_KEY=
```

For production builds, set these in **Expo Dashboard → Environment variables**.
Set `EXPO_PUBLIC_POSTHOG_KEY` in the production EAS environment to enable usage
analytics. A missing token disables analytics. The app uses the US PostHog
endpoint, and users can turn collection off from **Settings → Privacy**.

`EXPO_PUBLIC_CLERK_ENVIRONMENT` is a release safety check. Production builds
must use `production` with a matching `pk_live_` publishable key. The historical
bridge release intentionally used development credentials, but current source
fails closed if a production build is configured that way again.

`EXPO_PUBLIC_SOURCE_PLAYBACK_MODE` is the playback rollback control. `embedded`
allows the user-initiated YouTube and TikTok players; `external` keeps the same
creator-source actions but never mounts a provider WebView. Builds made after
the EAS Update setup include the native update client and environment-specific
channels. Store this plaintext variable in each matching EAS environment so
builds and updates resolve the same value. To roll back, set `external` in the
preview EAS environment. Publish it with
`eas update --channel preview --environment preview`, verify it, then repeat
both steps for production. Restore `embedded` through the same preview-first
flow. App versions installed before the update client ships still require a new
binary.

Customers who missed the bridge can use **Restore my library** on the sign-in
screen. It verifies the existing account by email code, creates a durable
password, and never creates a replacement recipe library. Apple Hide My Email
users should enter their existing relay address. Before a release, prove that
Clerk's production email source is registered with Apple Private Email Relay and
that a physical TestFlight device receives the reset code.

## API Configuration

- **Development:** Auto-detects a local/private machine address. It never falls
  back to production; a remote target requires an explicit exceptional override.
- **Preview:** Requires an explicit HTTPS `EXPO_PUBLIC_API_BASE_URL`.
- **Production:** Uses `https://recipe-api-x5na.onrender.com`

Non-production builds display their environment and API host at the top of the
app so testers can immediately see where changes are going.

## Features

### Core
- **Extract from Video** - Paste a video URL, get a structured recipe
- **Scan Recipe Card** - Take a photo of handwritten/printed recipes (OCR)
  - Multi-image support for multi-page recipes
  - Review & edit before saving
- **My Recipes** - Personal collection with search & filter
- **Discover** - Browse public recipes from all users
- **Save/Bookmark** - Save others' recipes to your collection
- **Safety Controls** - Privately report recipes or contributors, block/unblock contributors, track reviews, and appeal moderation holds

### AI-Powered
- **Video Extraction** - OpenAI extracts structured recipes from cooking videos
- **Photo OCR** - OpenAI vision reads handwritten and printed recipes
- **Recipe Chat** - Ask questions and get substitutions or scaling tips
- **Auto Tags** - AI-suggested tags for manual recipes
- **Nutrition Estimation** - AI estimates nutrition for manual recipes

### Organization
- **Collections** - Group recipes into custom folders
- **Grocery List** - Add ingredients, check off while shopping
  - Items grouped by recipe with collapsible sections
  - "Added by hand" first, for items people type in
  - Collapse state persists between sessions
- **Meal Planner** - Plan your weekly meals
  - Add recipes to Breakfast, Lunch, Dinner, Snack slots
  - Browse My Recipes, Saved, or Discover to add meals
  - Quick filters by cook time and tags
  - Add entire week's ingredients to grocery list
  - Navigate between weeks
- **Search** - Find by title, tags, or ingredients

### Editing
- **Edit Recipes** - Modify any recipe you own
- **Re-extract** - Re-run AI extraction with latest model (owners & admins)
- **Version History** - View all changes, restore any previous version
- **Restore Original** - Revert to original AI extraction
- **Personal Notes** - Add private notes to your recipes
- **Manual Entry** - Add your own recipes with photo upload

### Cook Mode
- **Step-by-Step View** - Focus on one step at a time with large text
- **Screen Stays On** - No more tapping to keep the screen awake
- **Built-in Timers** - Auto-detects times in steps, tap to start
  - Pause, resume, reset, stop controls
  - Vibration alert when timer completes
- **Ingredients Reference** - Quick slide-up view of all ingredients
- **Swipe Navigation** - Swipe or tap to move between steps
- **Completion State** - Clear finish screen when you complete the recipe

## Project Structure

```
app/                    # Expo Router screens
├── (auth)/             # Sign-in, sign-up
├── (tabs)/             # Main tab navigation
│   ├── index.tsx       # Extract tab (video URL, OCR, manual)
│   ├── history.tsx     # My Recipes
│   ├── discover.tsx    # Public recipes
│   ├── planner.tsx     # Meal planner (weekly view)
│   ├── grocery.tsx     # Grocery list
│   └── settings.tsx    # Settings & profile
├── recipe/[id].tsx     # Recipe detail
├── cook-mode/[id].tsx  # Step-by-step cooking view
├── ocr-review.tsx      # OCR extraction review
├── add-recipe.tsx      # Manual recipe entry
└── _layout.tsx         # Root layout + auth

components/             # Reusable UI
├── Themed.tsx          # Theme-aware components
├── RecipeCard.tsx      # Recipe list item
├── ExtractionProgress.tsx
├── AddIngredientsModal.tsx
└── ...

hooks/                  # React Query hooks
├── useRecipes.ts       # Recipe CRUD + extraction
├── useGrocery.ts       # Grocery list
├── useCollections.ts   # Collections
└── useMealPlan.ts      # Meal planning

lib/
├── api.ts              # API client (axios)
└── auth.ts             # Clerk helpers
```

## Building for Production

### iOS (App Store)

```bash
# Build
eas build --platform ios --profile production

# Submit to TestFlight
eas submit --platform ios --latest
```

### Android (Play Store)

```bash
eas build --platform android --profile production
eas submit --platform android --latest
```

## Tech Stack

- **Framework:** React Native + Expo
- **Navigation:** Expo Router (file-based)
- **State:** React Query (TanStack Query)
- **Auth:** Clerk (Apple, Google, Email)
- **Error Monitoring:** Sentry (crash reporting, performance tracking)
- **Animations:** react-native-reanimated
- **UI:** Custom themed components

## Related

- **Backend API:** [recipe-api](https://github.com/Shimizu-Technology/recipe-api)
- **Changelog:** See [CHANGELOG.md](./CHANGELOG.md)
- **Roadmap:** See [ROADMAP.md](./ROADMAP.md)

## License

Private - Shimizu Technology
