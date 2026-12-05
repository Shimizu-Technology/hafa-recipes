# Håfa Recipes Release Candidate — 3.1.0 (128)

**Date:** 2026-12-04 (UTC) / 2026-12-05 (Guam)  
**Ticket:** #763 (`Shimizu-Technology/hafa-recipes`, program `hafa-recipes-2027`)  
**PR:** https://github.com/Shimizu-Technology/hafa-recipes/pull/847 (`prog/recipes-p1-10-release` -> `main`)

## Build & Version Provenance

- **Commit built:** `c3660824b59d54dc1a412386f8c069220bc820ba` (clean working tree)
- **Base `origin/main`:** `f4a9d884`
- **Live production API verified (read-only):** `https://recipe-api-x5na.onrender.com/release` -> `{"commit":"72b7b0f74df0"}`, `/health` -> `{"status":"ok"}`
- **App Store version check:** `3.0.0` is live (`READY_FOR_SALE`, released `2026-11-24T18:22:36Z`), so marketing version was bumped to **`3.1.0`**.
- **Build number:** Highest existing App Store Connect / EAS build was `125` (`3.0.0`). EAS remote `autoIncrement` consumed `126` and `127` during local build retries (see *Notes / Anything Odd* below), so the built and uploaded candidate is **`3.1.0 (128)`** (`mobile/app.json` updated to match `128`).
- **Pre-build checks (`mobile/`):**
  - `npm test` (Vitest): 222 test files passed, 1876 tests passed (including `lib/usageAnalytics.test.ts`, confirming PostHog analytics no-ops with zero SDK load, zero client init, and zero network calls when `EXPO_PUBLIC_POSTHOG_KEY` is absent).
  - `npm run typecheck`: passed.
  - `npm run doctor`: 21/21 checks passed.
  - `npm run audit:runtime`: 0 unexpected findings.

## IPA Verification

Verified signed IPA (`39,637,895` bytes, SHA-256 `e192360910300e865ee7b65be70e7cf7f6746464571e3b1db7b577c1b7e17fa8`):

| Target | Bundle Identifier | Version | Build | Min iOS |
|---|---|---|---|---|
| `HfaRecipes.app` | `com.shimizutechnology.recipeextractor` | `3.1.0` | `128` | `17.0` |
| `HafaGroceryWidget.appex` | `com.shimizutechnology.recipeextractor.grocery-widget` | `3.1.0` | `128` | `17.0` |
| `ShareExtension.appex` | `com.shimizutechnology.recipeextractor.share-extension` | `3.1.0` | `128` | `17.0` |

- **Export compliance (`ITSAppUsesNonExemptEncryption`):** `false`
- **Codesign (`codesign --verify --deep --strict --verbose=2`):** PASS (`valid on disk`, `satisfies its Designated Requirement`)
- **JS bundle (`main.jsbundle`):** `8,981,932` bytes, Hermes bytecode (`HBC`), SHA-256 `370c7baf5570e3128a398bec904f684fb1dc10399e8b525eac54560f6135f215`
  - Production API URL (`https://recipe-api-x5na.onrender.com`): **present**
  - Production Clerk publishable key (`pk_live_*`): **1 match**, decoded issuer `clerk.hafa-recipes.com`
  - Development Clerk key (`pk_test_*`): **0 matches**
  - PostHog key (`phc_*`): **0 matches** (intentionally absent from EAS `production` per Leon's deferral)

## TestFlight & App Store Connect Status

- **ASC App ID:** `6755892896` (`com.shimizutechnology.recipeextractor`)
- **Delivery / Build ID:** `611384dd-6210-4ac7-99a2-692444801c87`
- **Uploaded:** `2026-12-04T06:57:02-08:00` (direct via `xcrun altool` using EAS-stored ASC API key in memory)
- **Processing state:** **`VALID`** (`expired: false`)
- **Internal TestFlight state:** **`IN_BETA_TESTING`** (`autoNotifyEnabled: true`)
- **Internal group:** **`Team (Expo)`** (`fa7915c7-a77e-456f-a0c6-66c089a22ac3`, `isInternalGroup: true`, `hasAccessToAllBuilds: true`)
- **What to Test (`en-US`):** `Copy recipe text, Surprise me from your library, cost estimates.`
- **App Store Review submission:** **Not submitted** (`externalBuildState: READY_FOR_BETA_SUBMISSION`)

## Notes / Anything Odd

1. **Build numbers `126` and `127` consumed by local build retries (no IPA uploaded for either):**
   - `126` failed in Fastlane's `xcodebuild -showBuildSettings` at the default 3s base timeout; resolved by passing `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5`.
   - `127` hung in Xcode 26.5's `clang-stat-cache` (`CFRunLoopRun`); resolved by passing `GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO"`, which let `128` archive and export cleanly.
2. **Upload path:** `eas submit --what-to-test` rejected `changelog` as Enterprise-only, and plain `eas submit` sat queued for 10 minutes waiting for an available EAS submitter. Uploaded directly via `xcrun altool --upload-app` with the EAS-managed ASC API key (ephemeral `0600` key file deleted immediately in `finally`), then set `whatsNew` via the App Store Connect API (`PATCH /v1/betaBuildLocalizations`).
3. **Apple SDK reminder warning (code `90725`):** `altool` reported 0 errors and 1 informational warning that starting April 2027 apps must be built with the iOS 27 SDK (this build used Xcode's iOS 26.5 SDK).
4. **EAS production variables unchanged:** No EAS environment variables were created or modified; `EXPO_PUBLIC_POSTHOG_KEY` remains absent.

## Submission

- **Version:** `3.1.0` (`appStoreVersion` ID: `96c3b2e9-b57c-4305-ac49-6559d9a8145f`)
- **Build:** `128` (`611384dd-6210-4ac7-99a2-692444801c87`, `VALID`)
- **Review Submission ID:** `56ab2ab2-0ec5-4d02-97e7-2df3b1a96506`
- **Submitted at:** `2026-12-05T04:59:19Z` (UTC) / `2026-12-05T14:59:19+10:00` (ChST)
- **State:** `WAITING_FOR_REVIEW` (`appStoreState: WAITING_FOR_REVIEW`, `appVersionState: WAITING_FOR_REVIEW`, `reviewSubmission.state: WAITING_FOR_REVIEW`)
- **Release type:** `AFTER_APPROVAL` (automatic release after App Review approval)
- **What's New (`en-US`):**
  - Copy a recipe's ingredients in one tap, or long-press any step to copy it.
  - Surprise me can now pick from your own recipes.
  - See an estimated cost for your recipes, updated as you change ingredients.
  - Fixes and improvements.
- **Metadata & Review details:** Localized listing fields (`en-US`) and App Review details carried over from `3.0.0`; screenshots, pricing, availability, and App Privacy unchanged (App Privacy updated and published prior to submission).
