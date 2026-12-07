# Håfa Workouts 1.1.0 (52) TestFlight record

Purpose: put the UI-07 "a tap never moves the button" work (#957 and its follow-ups #959/#961) on Leon's phone. TestFlight only; nothing was submitted for review.

Build source commit: `8fd2a6bcb` (`origin/main` at the #961 merge, the required minimum), clean tree for `workouts-mobile/`. Main moved on during the release (#962, #963, #964 and later); none of that is in this build. No version bump: `workouts-mobile/app.config.ts` is `1.1.0`, and App Store Connect has `1.1.0` in `PREPARE_FOR_SUBMISSION` (not released), so it still accepts builds.
Previous build: `1.1.0 (51)`, `VALID`, uploaded 2026-11-23. There was no earlier Workouts TestFlight record in `output/`, so I took the previous number from App Store Connect.

## Build number

**52.** EAS logged "Incremented buildNumber from 51 to 52" (`appVersionSource: "remote"`, `autoIncrement` on `production`). No repository file changed for the bump.

## Smoke test before building (simulator, dev build)

iPhone 16 Pro, iOS 18.5, dev client built locally from `8fd2a6bcb` with `eas build --profile development --local` (ad-hoc signed, so Clerk's Keychain works), JS served by Metro from this worktree. Workouts has no EAS `development` environment variables, so the Clerk **development** publishable key came from the Recipes `development` environment (the two apps share one Håfa API and sign-in, so I assumed the same development instance; I did not confirm it, and the failed-sign-in check works either way) via a `0600` untracked env file, deleted afterwards.

- **Failed sign-in (wrong password), Workouts: pass.** "Could not complete sign-in. Check your details and connection, then try again." shows in a red card on screen below the form with no scrolling. With the keyboard already hidden, a second tap on Sign in left the button at `y=526, h=50` before and after, and the message stayed at `y=760`. On the first tap the keyboard was up; the app dismisses it on submit, so the page re-lays-out (the button went from `y=314` to `y=526`). That shift comes from the keyboard going away, not from the error appearing. (The API was unreachable, so the message is the generic one; the sign-in screen itself doesn't need the API.)
- **Failed Add workout save: not run.** It needs a signed-in account and the API. Docker was down and the repo documents no dev or staging API (only production), so per the brief I skipped it rather than point at production. This one still needs a check on the TestFlight build.

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `workouts-mobile/` (eas-cli 19.1.0, Node 22.22.3, Xcode 26.6 / iOS 26.5 SDK) after `npm ci`. The gate saw a 1-minute load of 14.7; by the time the build had started it read 17.2 (other sessions' load kept climbing during the build). Succeeded on the first attempt, not cancelled. EAS production environment variables were read, not changed.

## IPA verification (`hafa-workouts-1.1.0.ipa`, 38,950,024 bytes, SHA-256 `f5d57dab99ebd96af54fba25cf06b6681745b85c8015565af76df637f729d427`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafaworkouts` | 1.1.0 (52) | `*[expo] com.shimizutechnology.hafaworkouts AppStore 2026-10-11T15:27:04.518Z` | `5114bb6f-80d4-479c-bb33-3482d66eeee4` |
| `PlugIns/ShareExtension.appex` | `com.shimizutechnology.hafaworkouts.share-extension` | 1.1.0 (52) | `*[expo] …share-extension AppStore 2026-10-11T14:32:16.075Z` | `51cec4fa-40c3-4c29-ae13-af391651ed8e` |
| `Watch/HafaWatch.app` | `com.shimizutechnology.hafaworkouts.watchkitapp` | 1.1.0 (52) | `*[expo] …watchkitapp AppStore 2026-11-17T02:21:00.515Z` | `c4a5c605-a0ec-4327-a9ef-e7c57767bb25` |

- All three targets are signed by "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`; `codesign --verify --deep --strict` passes on each.
- **Profiles unchanged from the last build:** there was no earlier record to diff, but every profile above was created before build 51 was uploaded (the newest is 2026-11-17, build 51 went up 2026-11-23), so EAS reused existing profiles and created none.
- Production config: `main.jsbundle` (7,408,517 bytes) has the production API `https://recipe-api-x5na.onrender.com` once and one Clerk key, `pk_live_Y2xl…`; no `pk_test_` key and no `127.0.0.1:8000` dev API URL.
- Proof this build carries #957: the bundle contains `Nothing to undo yet` and `Paused · resume to log` (the latter stored as UTF-16, found by searching for the UTF-16 bytes). Neither string is in the Workouts source at `91afc3a48`, before #957.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` using the EAS-managed App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) fetched into memory and written to an ephemeral `0600` file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). Never printed. ASC build id `9722eecd-4e6a-4c84-a945-8ecd1329c2c7`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing: **`VALID`**, `expired: false`, export compliance `usesNonExemptEncryption: false`.
- Group: **`Leon`** (`c024fd43-aec0-481d-b3a1-8a172d2f1002`, internal, the app's only group). It has `hasAccessToAllBuilds: false`, so I added build 52 to it explicitly through the API, and confirmed it appears in the group's build list. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Buttons stay put when you tap: Undo during a class, Log set when paused (it now says 'Paused · resume to log'), the exercise timer, and the weight −/+ buttons. Sign-in errors show where you can see them. Also includes everything from the last build.
```

## Not done

The Add workout failed-save check (see above). No other simulator checks beyond the sign-in error; the other UI-07 behaviors were gated through #957/#959/#961. The build has not been run from TestFlight on a device. No API deploy, no migration, no production data writes, no App Store submission, no external TestFlight submission, no EAS environment variable or credential changes.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/workouts/release-ui07-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `result.json`, `what-to-test.txt`, `load-at-start.log`) and `~/.local/state/verify/recipes/release-ui07-2026-12-07/workouts-signin-error.png`. The IPA and its extracted copy were deleted. No ASC key file or `.hafa-asc-*` directory remains. The dev-client simulator build, its tarball, the `0600` env files, the Metro server and the dev apps installed on the simulator were removed; the simulator was shut down and its lifecycle claim released.
