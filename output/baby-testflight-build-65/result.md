# Håfa Baby family build 1.2.0 (65) TestFlight record

**Build number: 65, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 15.54 right after it, so the build waited. It read 13.08 about 20 seconds later, under the limit of about 15, and the build started then. EAS logged "Incremented buildNumber from 64 to 65". Nothing was cancelled or restarted.

Purpose: put the layout-shift fixes from #1007, #1008 and #1010 on Leon's and Kami's phones.
Build source commit: `9dc9c21a4be71b86530440f61912b42ce0b7a600` (`origin/main`, the merge of #1010).
Previous family build: `1.2.0 (64)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (64)`, `VALID`. This upload is `1.2.0 (65)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (65) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 64) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (65) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (65) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 64. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` text is Clerk's own "expected format: pk_test_..." error messages.
- Proof this build carries the fixes. Each string was copied from the source at the build commit and found in `main.jsbundle`:
  - "Discard this?" (`app/log/[tracker].tsx`, the new log sheet from #1007/#1010), found once as UTF-8.
  - "What you typed here isn’t saved." (same file; it has a curly apostrophe, so Hermes stores it as UTF-16), found once as UTF-16LE.
  - "New at the top of the page." (`components/ui.tsx`, #1008), found once as UTF-8.
- `main.jsbundle` SHA-256: `eb13fc595a8dab83c5c1d6c51c81eb697281227232a19e868ddb48bb8b090172`.

## API gate

- #1007, #1008 and #1010 change the mobile app only, so this build doesn't need a new deploy. I read the Render API once, read-only, at upload time (17:18Z on Dec 8): service `srv-d4l28evgi27c73es0ag0` was live on the #1005 deploy (`dbfafe550`, `dep-dcbuabu7bikc738oth10`), and `/health` returned 200.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `13c41659-ae0a-4285-b7f8-5aaa7fd44f7b`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 65, 64, 63, 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed).
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Logging opens in a sheet.
Logging forms on Today, Tracker, Add and Growth now open in a sheet that slides up over the page. The page underneath doesn't move. After Save the sheet closes, a short message offers Undo, and you're right where you were.

Swipe down to close.
If you swipe the sheet down after typing something, it asks "Discard this?" first.

Milestones stay put.
Checking a Milestone no longer pushes the list. Tap it again for the date, a photo, or to take it back.

Large text.
At large text, Today no longer jumps to the top when something new is logged. A "New at the top" message with Show appears instead.

Please check.
Open and close a few tiles on Today and Tracker. Tell us whether anything still moves.
```

## Not done

No test, typecheck or simulator run was done for this release; #1007, #1008 and #1010 were gated through their own PRs. The checks above are static (signing, entitlements and binary contents). The fixes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 64 to 65.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b65-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no processes from this release are left running.
