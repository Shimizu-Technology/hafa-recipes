# Håfa Baby family build 1.2.0 (66) TestFlight record

**Build number: 66, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 15.09 right after it, so the build waited. It read 13.14 about 25 seconds later, under the limit of about 15, and the build started then. EAS logged "Incremented buildNumber from 65 to 66". Nothing was cancelled or restarted.

Purpose: put #1012, the last of the UI-07 layout-shift fixes and the CI guard, on Leon's and Kami's phones.
Build source commit: `aa3c8a00e6b9502ff953c692998e34e1c7f6136e` (`origin/main`, the merge of #1012).
Previous family build: `1.2.0 (65)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (65)`, `VALID`. This upload is `1.2.0 (66)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (66) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 65) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (66) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (66) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 65. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` text is Clerk's own "expected format: pk_test_..." error messages.
- Proof this build carries #1012. Each string was copied from `gh pr diff 1012`, is absent from the source before the merge (`aa3c8a00e^1`), and was found in `main.jsbundle`:
  - "Tap one of the log buttons to add one." (`app/(tabs)/tracker/index.tsx`, the new empty-day line), found once as UTF-8.
  - "That day can’t be logged: it isn’t a real date, or it hasn’t happened yet. Nothing has changed." (`app/log/[tracker].tsx`, the invalid-day notice; it has curly apostrophes, so Hermes stores it as UTF-16), found once as UTF-16LE.
- `main.jsbundle` SHA-256: `5d37a330f746b8b7dfaada63fbf74a0ec37ff0eec5dc5b71204d38edafb3ade9`.

## API gate

- #1012 changes the mobile app only, so this build doesn't need a new deploy. I read the Render API once, read-only, at upload time (18:27Z on Dec 8): service `srv-d4l28evgi27c73es0ag0` was live on the #1005 deploy (`dbfafe550`, `dep-dcbuabu7bikc738oth10`), and `/health` returned 200.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `c1200c2f-56ab-46fd-8931-73a240e21f2b`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 4 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 66, 65, 64, 63, 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed).
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
The last of the "things that move" fixes.

Time choices.
Tapping "Now" in a log form opens the time choices below Save, so Save stays where it is.

Bottles.
"Same as last time" and the oz/mL switch no longer push the bottle buttons down.

Errors.
In Edit and Settings, an error shows as a short message instead of moving the page.

Feeding card and Growth.
The feeding card and Growth's chart chooser no longer jump.

Contractions.
While a contraction is running, the setup rows stay where they are, dimmed.

Large text.
The last small shift after saving at large text is fixed.

Please check.
Open, close and switch a few tiles on Today and Tracker. Does anything still move?
```

## Not done

No test, typecheck or simulator run was done for this release; #1012 was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The fixes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 65 to 66.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b66-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running. After the upload, a `log stream` watching "altool" (PID 36150, parent launchd, started 04:28 local) was running alongside a matching one for "Xcode" (PID 40364). This release didn't start either, so both were left alone.
