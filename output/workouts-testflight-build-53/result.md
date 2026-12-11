# Håfa Workouts 1.1.0 (53) TestFlight record

Purpose: put the offline mode (#1067, with #1052) on Leon's phone. When hafa-recipes.com expired on Dec 10, sign-in could not load and the app sat on its loading screen forever. With this build, after about 8 seconds the app opens for the account last signed in on this phone, under a banner: "Can't reach sign-in right now. Workouts you log are saved on this phone and will sync when it's back. Tap to check again." Training continues, and results queue and sync once sign-in is back. TestFlight only; nothing was submitted for review or for external testing. App-only build; the API was already live (see "API gate").

Build source commit: `27d073aec36a1b979b310062cb6574d69b006bab` (`origin/main`, which contains #1067's merge `11a458bfb`), clean tree. The `workouts-mobile/` changes since build 52 (`8fd2a6bcb`) are #1052 (`471dd2050`, offline idle and pacing fixes in `app/_layout.tsx`) and #1067. No version bump: `workouts-mobile/app.config.ts` is still `1.1.0`.
Previous build: `1.1.0 (52)`, `VALID` (record: `output/workouts-testflight-build-52/`). No later Workouts release record exists on main.

## Build number

**53.** ASC's latest Workouts build before this was `1.1.0 (52)` (build id `9722eecd-4e6a-4c84-a945-8ecd1329c2c7`), and `eas build:version:get` also said 52. EAS logged "Incremented buildNumber from 52 to 53" (`appVersionSource: "remote"`, `autoIncrement` on `production`). No repository file changed for the bump.

## API gate

`api/` changed since build 52, but Render's live deploy is `dep-dcdmfee0tbcc73d81qu0` on `f71847e0d4`, and nothing under `api/` changed between `f71847e` and the build commit. `https://recipe-api-x5na.onrender.com/health` returned 200 and `https://clerk.hafa-recipes.com/v1/environment` returned 200 before the builds. Render key read from `~/.render/cli.yaml`, never printed.

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `workouts-mobile/` (eas-cli 19.1.0 via `npx`, Node 22.23.5 from Homebrew `node@22`, Xcode 26.6 / iOS 26.5 SDK) after `npm ci`. Same profile and EAS production environment as build 52; env was read, not changed. Succeeded on the first attempt in about 12 minutes, run after the Recipes 132 build had finished and uploaded.

Load gate: the 1-minute load was 328 when the wait began (the Recipes build had just ended). It passed after 4 minutes at 26.9, and the build started at 03:47Z.

## IPA verification (`hafa-workouts-1.1.0.ipa`, 38,959,479 bytes, SHA-256 `e575fbce1509538d6761f17c1633c95e965c788e4c0668c4c1d71f26871dc86c`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafaworkouts` | 1.1.0 (53) | `*[expo] com.shimizutechnology.hafaworkouts AppStore 2026-10-11T15:27:04.518Z` | `5114bb6f-80d4-479c-bb33-3482d66eeee4` (same as build 52) |
| `PlugIns/ShareExtension.appex` | `com.shimizutechnology.hafaworkouts.share-extension` | 1.1.0 (53) | `*[expo] …share-extension AppStore 2026-10-11T14:32:16.075Z` | `51cec4fa-40c3-4c29-ae13-af391651ed8e` (same) |
| `Watch/HafaWatch.app` | `com.shimizutechnology.hafaworkouts.watchkitapp` | 1.1.0 (53) | `*[expo] …watchkitapp AppStore 2026-11-17T02:21:00.515Z` | `c4a5c605-a0ec-4327-a9ef-e7c57767bb25` (same) |

- All three targets are signed by "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`; `codesign --verify --deep --strict` passes on each.
- Production config: `main.jsbundle` (7,434,632 bytes) has the production API `https://recipe-api-x5na.onrender.com` once and exactly one Clerk key, `pk_live_Y2xl…`. The two `pk_test_` hits are inside Clerk's own error text ("expected format: pk_test_... or pk_live_..."); no `pk_test_` key and no `127.0.0.1:8000` dev API URL.
- Proof this build carries #1067: each string below is in the bundle and in `workouts-mobile/` on main, and `git grep` finds none of them in `workouts-mobile/` (tests excluded) at build 52's commit `8fd2a6bcb`. All four contain a curly apostrophe or sit in one, so Hermes stores them as UTF-16LE; they were searched for in both encodings. "Tap to check again." is the end of the banner string, so its hit is the same occurrence.

| String | Source on main |
| --- | --- |
| `Can’t reach sign-in right now. Workouts you log are saved on this phone and will sync when it’s back. Tap to check again.` | `lib/offline-account.ts` |
| `Tap to check again.` | `lib/offline-account.ts` |
| `Håfa Workouts couldn’t reach its sign-in service. Nothing on this phone was changed.` | `app/_layout.tsx` |
| `Your workout is still open, so sign-in will reopen after you finish it. It’s saved on this phone.` | `app/_layout.tsx` |

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` using the EAS-managed App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) fetched into memory and written to an ephemeral `0600` file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). Never printed. Delivery UUID / ASC build id `f29b88d8-2ac2-4a7a-896a-41065ae8dc66`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing: **`VALID`** on the 10th 30-second poll, `expired: false`, export compliance `usesNonExemptEncryption: false`.
- Group: **`Leon`** (`c024fd43-aec0-481d-b3a1-8a172d2f1002`, internal, the app's only group). It has `hasAccessToAllBuilds: false`, so I added build 53 to it through the API (204) and confirmed it appears in the group's build list. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Offline mode. If the app can't reach its sign-in service (no signal, or sign-in is down), it no longer loads forever. You keep training under a banner that says "Can't reach sign-in right now. Workouts you log are saved on this phone and will sync when it's back. Tap to check again." Workouts you log are kept on the phone and sync once sign-in is back.

Please try: open the app once while online. Turn on Airplane Mode, force-quit the app, and open it again. You should see the banner, and you can still start and log a workout. Then turn Airplane Mode off and tap the banner. It should go away, and the workout you logged should show up in your history.

Everything else is the same as build 52.
```

## Not done

No simulator or device run of this build; see `device-checks.md` for the checks still to do on a phone. The fix is verified here by its source commits and the bundle strings above. No API deploy, no migration, no production data writes, no App Store submission, no external TestFlight submission, no EAS environment variable or credential changes.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/workouts/release-b53-2026-12-11/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `load-wait.log`, `load-at-start.log`, `strings-check.log`, `what-to-test.txt`, `npm-ci.log`). The IPA and its extracted copy were deleted. No ASC key file or `hafa-asc-*` directory remains. No simulators, servers or other long-running processes were started.
