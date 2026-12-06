# Håfa Recipes 3.2.0 (129) TestFlight record

Purpose: put the public-by-default publishing change, the Coffee & Cinnamon colors, the Spiced Cinnamon app icon and the quiet sign-in retry on Leon's and Kami's phones. TestFlight only: no App Store version was created and nothing was submitted for review.

Build source commit: `91afc3a48626210e58abb3c8afe1fbcad6326fe1` (`origin/main`, merge of #934, the 3.2.0 version bump; contains the #930 merge `0413f95d9`).
Previous build: `3.1.0 (128)`, now `READY_FOR_SALE` on the App Store (ASC build `611384dd-6210-4ac7-99a2-692444801c87`). It was not touched.

## What's in it (since 3.1.0 (128))

- #930 New recipes are public by default; Settings → Sharing "New recipes start as: Public / Private"; one-time publishing agreement with "Save private instead"; "Make private" on the Saved card of shared-in recipes. Server side (migration 071, API at `0413f95d`) is already live.
- #929 Coffee & Cinnamon colors.
- #931 Spiced Cinnamon app icon.
- #916 no surprise sign-outs from Keychain glitches; a quiet retry before "session expired".

## Version and build number

- App Store Connect before the build: `3.1.0` `READY_FOR_SALE` (an earlier attempt on `0413f95d` stopped with BLOCKED for that reason). Latest build was `128`.
- `mobile/app.json` is `3.2.0` (from #934). `appVersionSource: "remote"` plus `autoIncrement` on `production`: EAS reported "Incremented buildNumber from 128 to 129". No repository file changed for the bump.
- ASC shows pre-release version `3.2.0` for this build. There is no `3.2.0` App Store version.

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `mobile/` (eas-cli 19.1.0, Node 22.12.0 after `npm ci`, Xcode 26.6 / iOS 26.5 SDK). The 1-minute load average was 9.9 at the start (under 15, no wait). The first attempt failed in a second because the `eas` nodenv shim was unavailable under this Node version; the retry used `/opt/homebrew/bin/eas` and succeeded. EAS production environment variables were read, not changed.

## IPA verification (`hafa-recipes-3.2.0.ipa`, 39,638,675 bytes, SHA-256 `f5d1aa2664865fe5db1d15321506aa673b3abb9670989dbf5979b8f8d382c986`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.recipeextractor` | 3.2.0 (129) | `*[expo] com.shimizutechnology.recipeextractor AppStore 2026-08-16T17:27:53.684Z` | `2d36f0c7-32be-4683-80a5-04a5bffa5eb9` |
| `HafaGroceryWidget.appex` | `com.shimizutechnology.recipeextractor.grocery-widget` | 3.2.0 (129) | `*[expo] …grocery-widget AppStore 2026-08-23T00:08:47.543Z` | `270beddf-bfd4-4d03-9133-e6c035c69997` |
| `ShareExtension.appex` | `com.shimizutechnology.recipeextractor.share-extension` | 3.2.0 (129) | `*[expo] …share-extension AppStore 2026-08-16T17:28:30.839Z` | `5f85febe-68af-469f-83b2-5be504aa9bab` |

- Signing: all three targets are signed by "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)" with the Apple WWDR chain, `TeamIdentifier=4T358A5S74`. The widget and share extension use their existing App Store profiles (not new ones); all three have App Group entitlements, the main app has `aps-environment`. `codesign --verify --deep --strict` passes. Minimum iOS 17.0.
- Production config: `main.jsbundle` (8,999,692 bytes) contains the production API `https://recipe-api-x5na.onrender.com`. The one embedded Clerk key is `pk_live_Y2xl…`, which decodes to `clerk.hafa-recipes.com`. The only `pk_test_` and `phc_` text is inside library error messages (no real keys; PostHog stays absent as in 3.1.0).
- New strings present in the bundle: `New recipes start as`, `Save private instead`, `Make private`.
- App icon: the built `AppIcon60x60@2x.png` (120×120) shows the Spiced Cinnamon mark and matches `output/recipes-cinnamon-icon-2026-12-06/after-60.png`.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `6af03b35-ea0f-4883-b2b9-681723fc67a1`. One informational warning (90725): built with the iOS 26.5 SDK; iOS 27 SDK is required from April 2027.
- Processing state: **`VALID`** (about 3 minutes after upload), `expired: false`, export compliance `usesNonExemptEncryption: false`.
- Group: **`Team (Expo)`** (`fa7915c7-a77e-456f-a0c6-66c089a22ac3`, internal, `hasAccessToAllBuilds: true`), the only group for this app and the one build 128 used. The build joined it automatically and appears in the group's build list. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`):

```
New in this build (3.2.0):
• New look: Coffee & Cinnamon colors across the app, and a new Spiced Cinnamon app icon on your home screen.
• New recipes are now public by default. Settings → Sharing has "New recipes start as: Public / Private" so you can change it any time.
• The first time you save something public, you will see a short publishing agreement. You can tap "Save private instead" to skip it.
• Recipes shared in from another app now have "Make private" on the Saved card.
• No more surprise sign-outs. A brief Keychain hiccup no longer logs you out, and the app quietly retries before it says your session expired.

What to try:
1. Look at the new colors in Recipes, Plan and Settings, and check the new icon on your home screen.
2. Go to Settings → Sharing and switch "New recipes start as" between Public and Private.
3. With it on Private, save a new recipe and confirm it stays private (no publishing agreement).
4. Switch to Public and save a recipe. Read the agreement, then try "Save private instead" once.
5. Share a recipe into the app from Safari or another app, then tap "Make private" on its Saved card.
6. Leave the app closed for a while, reopen it, and tell us if you ever get signed out.
```

## Not done

No test, typecheck or simulator run (the commits were gated through their own PRs); the build has not been exercised on a device. No API deploy, no migration, no production data writes, no App Store version, no App Review submission, no external TestFlight submission, no EAS environment variable or credential changes. The 3.1.0 App Store version was not touched.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/recipes/release-3.2.0-2026-12-06/` (`eas-build.log`, `altool-upload.log`, `what-to-test.txt`). The IPA, its extracted copy and converted icon were deleted. The ASC key file directory was removed; no `~/.private_keys` directory remains. No processes, servers or simulators were started.
