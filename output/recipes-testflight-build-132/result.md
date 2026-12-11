# Håfa Recipes 3.2.1 (132) TestFlight record

Purpose: put the "Can't reach sign-in" fix (#1066) on testers' phones. When hafa-recipes.com expired on Dec 10, sign-in could not load and the app sat on its loading screen forever. With this build, after about 8 seconds the app says "Can't reach sign-in right now" with Try again, plus a read-only shelf of the saved account's grocery list and kept recipes. TestFlight only: no App Store submission, no external testing submission. App-only build; the API was already live (see "API gate").

The build number that shipped is **132**, as expected.

Build source commit: `27d073aec36a1b979b310062cb6574d69b006bab` (`origin/main`, which contains #1066's merge `3fa422386`). Clean tree, no local changes. The only `mobile/` change since build 131 (`494dd496`) is #1066.

## Version and build number

- Version `3.2.1` (`mobile/app.json` unchanged since build 131; no version edits made).
- ASC's latest Recipes build before this was `3.2.1 (131)` (build id `e9ad1207-e9f8-4fe3-96d8-b8b2ea30c4f7`, `VALID`), and `eas build:version:get` also said 131. EAS logged "Incremented buildNumber from 131 to 132".

## API gate

`api/` changed since build 131, but Render's live deploy is `dep-dcdmfee0tbcc73d81qu0` on `f71847e0d4`, and nothing under `api/` changed between `f71847e` and the build commit. `https://recipe-api-x5na.onrender.com/health` returned 200 and `https://clerk.hafa-recipes.com/v1/environment` returned 200 before the build. Render key read from `~/.render/cli.yaml`, never printed.

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `mobile/` (eas-cli 16.28.0, Node 22.23.5, Xcode 26.6 / iOS 26.5 SDK), after `npm ci`. Same `production` profile and EAS production environment as build 131; env was read, not changed. Succeeded on the first attempt in about 13 minutes.

Load gate: the 1-minute load was 110 to 230 when I started waiting. The wait (a 60-second poll, gate at 30) passed after 6 minutes at 25.6, and the build started at 03:25Z.

## IPA verification (`hafa-recipes-3.2.1.ipa`, 39,652,238 bytes, SHA-256 `f4b1194be7e85eca631acde915ba7561d3e67ad11e2c48d0f19bdd4f69bda092`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.recipeextractor` | 3.2.1 (132) | `*[expo] com.shimizutechnology.recipeextractor AppStore 2026-08-16T17:27:53.684Z` | `2d36f0c7-32be-4683-80a5-04a5bffa5eb9` (same as build 131) |
| `HafaGroceryWidget.appex` | `com.shimizutechnology.recipeextractor.grocery-widget` | 3.2.1 (132) | `*[expo] …grocery-widget AppStore 2026-08-23T00:08:47.543Z` | `270beddf-bfd4-4d03-9133-e6c035c69997` (same) |
| `ShareExtension.appex` | `com.shimizutechnology.recipeextractor.share-extension` | 3.2.1 (132) | `*[expo] …share-extension AppStore 2026-08-16T17:28:30.839Z` | `5f85febe-68af-469f-83b2-5be504aa9bab` (same) |

- All three targets are signed by "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`; `codesign --verify --deep --strict` passes on each.
- Production config: `main.jsbundle` (9,021,620 bytes) contains `https://recipe-api-x5na.onrender.com` once and exactly one Clerk key, `pk_live_Y2xl…`. The two `pk_test_` hits are both inside Clerk's own error text ("expected format: pk_test_... or pk_live_..."); no `pk_test_` key. No `127.0.0.1:8000` dev URL.
- Proof this build carries #1066: each string below is in the bundle and in `mobile/components/SignInUnreachable.tsx` on main, and `git grep` finds none of them in `mobile/` (tests excluded) at build 131's commit `494dd496`. Hermes stores the two with a curly apostrophe as UTF-16LE, so they were searched for in both encodings.

| String | In bundle as |
| --- | --- |
| `Can’t reach sign-in right now` | UTF-16LE |
| `couldn’t reach its sign-in service. Nothing on this phone was changed.` | UTF-16LE |
| `To read until sign-in is back. Changes wait until then.` | UTF-8 |

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` using the EAS-managed App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) read from EAS into memory and written to an ephemeral `0600` file in a `0700` temp directory, deleted in a `finally` ("key dir removed: true"). Never printed. Delivery UUID / ASC build id `3093568c-4a43-43c9-b690-b9f220edfa68`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing: **`VALID`** on the 7th 30-second poll, `expired: false`, `usesNonExemptEncryption: false`.
- Group: **`Team (Expo)`** (`fa7915c7-a77e-456f-a0c6-66c089a22ac3`, internal, `hasAccessToAllBuilds: true`); the build was already in the group's build list, so no attach call was needed. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
No more endless loading when sign-in is down. If the app can't reach its sign-in service, after about 8 seconds you'll see "Can't reach sign-in right now" with a Try again button. Below it is a read-only copy of the grocery list and kept recipes this phone saved for the last account that signed in. Nothing on the phone is changed.

Please try: open the app once while online. Turn on Airplane Mode, force-quit the app, and open it again. After a few seconds you should see the "Can't reach sign-in right now" screen with your grocery list and kept recipes. Then turn Airplane Mode off and tap Try again. The app should open as usual.

Everything else is the same as build 131.
```

## Not done

No simulator or device run of this build; see `device-checks.md` for the checks still to do on a phone. The fix is verified here by its source commit and the bundle strings above. No API deploy, no migration, no App Store submission or version change, no external TestFlight submission, no EAS environment variable or credential changes.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/recipes/release-b132-2026-12-11/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `load-wait.log`, `load-at-start.log`, `strings-check.log`, `what-to-test.txt`, `npm-ci.log`). The IPA and its extracted copy were deleted. No ASC key file or `hafa-asc-*` directory remains. No simulators, servers or other long-running processes were started.
