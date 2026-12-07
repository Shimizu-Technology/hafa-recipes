# Håfa Recipes 3.2.1 (130) TestFlight record

Purpose: put the UI-07 "a tap never moves the button" work (#957 and its follow-ups #959/#961) on Leon's and Kami's phones. TestFlight only: the App Store submission and its `3.2.0` version were not touched.

Build source commit: `8fd2a6bcb` (`origin/main` at the #961 merge, the required minimum) plus a local, uncommitted version-only bump described below. Main moved on during the release (#962, #963, #964 and later); none of that is in this build.

## Version and build number

- **Version used: `3.2.1`.** App Store Connect already has `3.2.0` as `READY_FOR_SALE` (released), so a new TestFlight build cannot go on the `3.2.0` train.
- **Build number: `130`** (EAS logged "Incremented buildNumber from 129 to 130"; ASC's latest before was `3.2.0 (129)`).
- Bumped the same three files #934 bumped, `3.2.0` → `3.2.1`: `mobile/app.json` (`expo.version`), `mobile/package.json` (`version`) and `mobile/package-lock.json` (the two top-level `version` lines). The bump was applied in the build worktree only. **It is not on `main` and is not in this PR** (the brief limited the PR to release records). To match the shipped build, a follow-up PR must land that same four-line bump. Until it does, a build from `main` would try `3.2.0`, which App Store Connect closes to new builds.

## Smoke test before building (simulator, dev build)

iPhone 16 Pro, iOS 18.5, simulator dev client built locally from `8fd2a6bcb` with `eas build --profile development --local`, JS served by Metro from this worktree. The Clerk **development** publishable key came from `eas env:pull development` into a `0600` untracked env file that was deleted afterwards. The API was unreachable (127.0.0.1:8000, Docker was down), which doesn't affect the sign-in screen.

- **Failed sign-in (wrong password), Recipes: pass.** The error "That email and password did not match. Try again, use Apple or Google, or restore your library below." appears directly under the Sign In button, fully on screen. With the keyboard already hidden, two taps on Sign In left the button at `y=562, h=50` before and after each tap, with the error in the same place. On the very first tap the keyboard was up; the app dismisses it on submit, so the page re-lays-out (the button went from `y=373` to `y=562`). That shift comes from the keyboard going away, not from the error appearing, and the error ends up in view under the button.
- **Failed Add workout save: Workouts only, see the Workouts record.**

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `mobile/` (eas-cli 19.1.0, Node 22.12.0, Xcode 26.6 / iOS 26.5 SDK) after `npm ci`. The 1-minute load average was 13.25 at the start (the gate is under 15; it took about 2 hours of waiting for other sessions' load to drop). It succeeded on the first production attempt and was not cancelled. EAS production environment variables were read, not changed.

## IPA verification (`hafa-recipes-3.2.1.ipa`, 39,640,859 bytes, SHA-256 `442c719f4290ce3865eba135e8089eb9c062ee9c8e3351f5609f4ce8ec4284c5`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.recipeextractor` | 3.2.1 (130) | `*[expo] com.shimizutechnology.recipeextractor AppStore 2026-08-16T17:27:53.684Z` | `2d36f0c7-32be-4683-80a5-04a5bffa5eb9` (unchanged since 3.2.0 (129)) |
| `HafaGroceryWidget.appex` | `com.shimizutechnology.recipeextractor.grocery-widget` | 3.2.1 (130) | `*[expo] …grocery-widget AppStore 2026-08-23T00:08:47.543Z` | `270beddf-bfd4-4d03-9133-e6c035c69997` (unchanged) |
| `ShareExtension.appex` | `com.shimizutechnology.recipeextractor.share-extension` | 3.2.1 (130) | `*[expo] …share-extension AppStore 2026-08-16T17:28:30.839Z` | `5f85febe-68af-469f-83b2-5be504aa9bab` (unchanged) |

- All three targets are signed by "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`; `codesign --verify --deep --strict` passes on each.
- Production config: `main.jsbundle` (9,005,580 bytes) has the production API `https://recipe-api-x5na.onrender.com` once and one Clerk key, `pk_live_Y2xl…`; no `pk_test_` key.
- Proof this build carries #957: the bundle contains `grocery-sync-status`, `useRevealMessage` and `StableLabel`, none of which exist in the 3.2.0 (129) source (`91afc3a48`); they come from #957. (The user-facing strings are in the Hermes bundle too, but the ones I tried either already existed in 3.2.0 or are stored as UTF-16 and don't grep.)

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` using the EAS-managed App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) fetched into memory and written to an ephemeral `0600` file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). Never printed. ASC build id `03852f55-138a-43e0-8a80-8296c35c8ff6`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing: **`VALID`**, `expired: false`.
- Group: **`Team (Expo)`** (`fa7915c7-a77e-456f-a0c6-66c089a22ac3`, internal, `hasAccessToAllBuilds: true`); the build is in the group's build list. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Buttons stay put when you tap: servings + and Reset, cook mode Back/Next, grocery check-offs while offline, chips, Make private and Save note. Sign-in errors from Apple or Google show right under those buttons.
```

## Not done

No other simulator checks beyond the sign-in error above (the other UI-07 behaviors were gated through #957/#959/#961). Sign-in errors from Apple and Google specifically were not exercised (no Apple/Google account on the simulator). The build has not been run on a device from TestFlight. No API deploy, no migration, no production data writes, no App Store submission or version change, no external TestFlight submission, no EAS environment variable or credential changes. Building the development profile ran `eas build --profile development`, which created the `development` EAS Update channel/branch on the Recipes project (a side effect of the CLI, not an env or credential change).

## Teardown

Evidence kept outside Git at `~/.local/state/verify/recipes/release-ui07-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `result.json`, `what-to-test.txt`, `load-at-start.log`, `signin-error.png`). The IPA and its extracted copy were deleted. No ASC key file or `.hafa-asc-*` directory remains. The dev-client simulator build, its tarball, the `0600` env files, the Metro server and the dev apps installed on the simulator were removed; the simulator was shut down and its lifecycle claim released.
