# Håfa Baby family build 1.2.0 (69) TestFlight record

**Build number: 69, as expected.** `npm ci` ran first. The 1-minute load was 10.65 afterwards, under the limit of about 15, so the build started at 11:08:57 local in one attempt. EAS logged "Incremented buildNumber from 68 to 69". The build ran in a background shell with a one-hour limit and took about 9 minutes.

Purpose: put #1019 (the Today photo strip) on Leon's and Kami's phones.
Build source commit: `c596d43a486a45a09b41568449081ec6a0a4225e` (`origin/main`, the merge of #1019). It also includes #1020's birth-day timeline, which shipped in build 68.
Previous family build: `1.2.0 (68)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (68)`, `VALID`. This upload is `1.2.0 (69)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (69) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 68) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (69) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (69) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 68. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key.
- Proof this build carries #1019. Each string below is in the source at `c596d43a4` and absent from `baby-mobile` (tests excluded) at `c596d43a4^1`, and was found once in `main.jsbundle`:
  - From `app/today-photos.tsx`: "Photos for Today", "The photos you choose take turns under the date on Today.", "Photos need a connection to load." and "No photos yet. Photos on moments, milestones and the journal can show here." (UTF-8), plus "Showing what’s on this phone. Older photos need a connection." and "Looking for photos…" (UTF-16LE because of the curly apostrophe and the ellipsis).
  - From `components/today-photos.tsx`: "Your photos need a connection.", "Choose photos for Today" and the accessibility hint "Opens the photo" (UTF-8).
  - The new `today_photos` profile field name (UTF-8).
  - Build 68's birth-day strings ("Left for the hospital", "Tap each one as it happens. It keeps the time now, and you can change it after.") are still present.
- `main.jsbundle` SHA-256: `fd9014855e4abc94148075f0349145f4935601741716dfb7608ccc2bffef696c`.

## API gate

- #1019 adds a `today_photos` profile field and changes move access in `moves.py`, so this build was attached only after that API was live. At upload (01:18–01:22Z on Dec 9), service `srv-d4l28evgi27c73es0ag0` was still live on `84e8a2c56`, because the API CI job for `c596d43a4` was queued and Render waits for checks to pass. So the build was uploaded and processed, but not attached.
- I read the Render API read-only once a minute. At 01:27:26Z it was live on the #1019 merge itself (`c596d43a4`, `dep-dccas1ec6qcc73e2g9k0`, finished 01:27:14Z), and `/health` returned 200 (checked again at 01:27:32Z). That was about 5 minutes after upload, inside the 120-minute window. The build was attached right after.
- The poller's deadline check failed to parse because GNU `date` was first on PATH. It kept polling, and the gate opened long before the deadline, so this had no effect.
- This release deployed nothing; Render's auto-deploy of `main` did.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 01:22Z on Dec 9. App Store Connect returned several transient HTTP 500s during the upload; altool retried and reported "UPLOAD SUCCEEDED". The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `a9cb8005-fdbe-40c5-bea5-8d4dcd3ed339`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 01:25Z).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 69, 68, 67 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set while the build waited for the API gate and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Photos on Today.
Today has a small photo strip under your name and the date. Pick which photos show from your journal, moments and milestones. It slowly rotates through them.

Reduce Motion.
With Reduce Motion on, the photos don't fade. You can scroll through them instead.

Private photos.
Photos you mark "Just me", or take back from caregivers, leave the other person's strip.

Two babies.
With two babies, the baby switcher sits above the strip.

Birth day.
The birth-day timeline from build 68 is still here.
```

## Not done

No test, typecheck or simulator run was done for this release; #1019 was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The change was not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 68 to 69.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b69-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `strings.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
