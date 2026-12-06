# Håfa Baby family build 1.2.0 (53) TestFlight record

Purpose: put the Home Screen and Lock Screen widgets (#924, #932) on Leon's and Kami's phones, with the privacy hardening for leaving a family or losing access (#923).
Build source commit: `6381d2aee0d186d4433358581fa26d2dd74feab8` (`origin/main`, merge of #932; at or after the required `6381d2ae`).
Previous family build: `1.2.0 (52)` (e832222b).

## What's in it (since build 52)

- #924 / #932 widgets (`BabyCareWidgets`, kind `HafaBabyCare`): small, medium and Lock Screen families. The medium widget has Wet, Dirty, Both (`LogDiaperIntent`) and Start feed (opens Today for now).
- #923 privacy hardening when leaving a family or losing access (nothing visible).
- Running-sleep card, Undo, People to call and the other build-52 features are unchanged.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (52)`, `VALID`. EAS reported "Incremented buildNumber from 52 to 53" (`appVersionSource: "remote"`, `autoIncrement`). No repository file changed for the bump.

## Build

- `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` from `baby-mobile` (eas-cli 19.1.0, Node 22.12.0 after `npm ci`, Xcode 26.6). The 1-minute load average was about 7 at the start, so there was no wait. The build took about 9 minutes and succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`hafa-baby-1.2.0-53.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (53) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (53) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (53) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (same as build 52) |

- Widget signing: signed with "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)" (`TeamIdentifier=4T358A5S74`, Apple WWDR chain). Entitlements: `com.apple.security.application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`.
- Widget binary (M3, not the placeholder): the appex Info.plist has `NSExtensionPointIdentifier = com.apple.widgetkit-extension` and `BabyCareKeychainGroup`. The binary contains `BabyCareWidgets`, `BabyCareWidget`, `HafaBabyCareBundle`, widget kind `HafaBabyCare`, `BabyCareStore`, `BabyCareSyncClient`, `BabyCareKeychain`, `StartFeedButton`, the description "Time since the last feed, the side to offer next and today's diapers.", the diaper intents ("Log a wet diaper", "Log a dirty diaper", "Log a wet and dirty diaper") and `Metadata.appintents` with `LogDiaperIntent`.
- Main app and share extension: same profile names and UUIDs as build 52. The main app keeps the App Group, `aps-environment: production`, associated domains and Sign in with Apple, and its keychain groups list `.share` and `.care`.
- Production config: `EXConstants.bundle/app.config` has `extra.healthAudience: private-family`. `main.jsbundle` has the production API `https://recipe-api-x5na.onrender.com`. The one Clerk key is `pk_live_…` and decodes to `clerk.hafa-recipes.com`. `People to call` is still in the bundle.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `677b75d5-b18f-4793-ad2a-c8927a765dff`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal). Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`):

```
New in this build:
• Widgets: add the Håfa Baby widget to your Home Screen or Lock Screen. Small shows "Fed 2h 10m ago · Left next". Medium shows today's wet and dirty counts, with Wet, Dirty, Both and Start feed buttons. Lock Screen shows the time since the last feed and the next side.
• Wet, Dirty and Both on the medium widget log a diaper right from the Home Screen. Start feed opens Today for now.
• Under the hood: tighter privacy when someone leaves a family or loses access. Nothing to see.
• Everything from the last build is the same: People to call, the running-sleep card, Undo, and Help on the care screens.

What to try:
1. Long-press the Home Screen, tap +, search Håfa Baby and add the small or medium widget.
2. Tap Wet on the medium widget. Open the app and check it shows in Today, then check it on the other phone.
3. Add the Lock Screen widget and check the time since the last feed and the next side.
4. Tap Start feed and make sure the app opens on Today.
```

## Not done

No test, typecheck or simulator run was done for this release (the commit was already merged and gated through its own PRs). The widget has not been exercised on a device; the checks above are static (signing, entitlements, binary contents). No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b53-2026-12-06/` (`eas-build.log`, `altool-upload.log`, `tf-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and temp profile dumps were deleted. No ASC key file, `~/.private_keys` directory or `baby-asc-*` directory remains. No processes or devices are left running.
