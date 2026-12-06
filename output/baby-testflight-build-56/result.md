# Håfa Baby family build 1.2.0 (56) TestFlight record

**Build number: 56, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 31.8 right after it and settled to 11.2 within about 2 minutes. The build started at a load of 13.1. EAS logged "Incremented buildNumber from 55 to 56". Nothing was cancelled or restarted.

Purpose: put the contraction end-time fix (#947) and the People to call changes on Leon's and Kami's phones.
Build source commit: `77e90c33acac5bdd8569cde339d2f93a338027b2` (`origin/main`, merge of #947; the required minimum). The production API was already deployed at that commit.
Previous family build: `1.2.0 (55)` (`383ad6e6`).

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (55)`, `VALID`. This upload is `1.2.0 (56)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0 is what ran; Node 22.12.0). It took about 8 minutes and succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`hafa-baby-1.2.0.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (56) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (56) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (56) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 55.
- Widget binary still has the stage-aware strings: `Contraction timer`, `Add the birth date in Håfa Baby` (UTF-8 bytes confirmed), `hafababy://contractions`, `hafababy://kicks`, "Open the contraction timer", "Open the kick counter". Widget Info.plist: `NSExtensionPointIdentifier = com.apple.widgetkit-extension`, `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: App Group, `aps-environment: production`, associated domains and Sign in with Apple are unchanged. Its keychain groups list `.share` and `.care`.
- Production config: `EXConstants.bundle/app.config` has `extra.healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) has the production API `https://recipe-api-x5na.onrender.com` and one Clerk key, `pk_live_…`. The two `pk_test_` matches are Clerk's own error text ("expected format: pk_test_... or pk_live_..."), not keys.
- New strings are in the bundle. Hermes stores strings with a curly apostrophe as UTF-16, so a plain `grep` misses them; a UTF-16 search found each once: "This contraction’s end was changed on the other phone, so theirs stands." (the `theirs stands` notice) and "Where we’ll deliver" (the People to call choice). "Discard changes" and "People to call" are in the bundle as UTF-8.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `74913f9d-3524-45f6-a856-9796e428cf0b`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 56, 55, 53, 52, 51, 50. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Fix a contraction's end time.
Open a contraction you stopped with the timer, tap Edit, and change Ended. Use the -30, -15, -5 and +5 minute buttons or 10 seconds shorter or longer.
Saving records only the new end time. The start stays as the timer set it.
You get 8 seconds to Undo, and during that time the change stays on your phone.
If the other phone changed the same end first, you'll see "theirs stands" and their time.

People to call.
You can mark one entry "Where we'll deliver", which completes this week's delivery task.
A doctor's name or number you were typing is kept if you leave the screen and come back, and "Discard changes" appears when that happens.
Tapping Save sends it. Tapping Discard changes throws it away.

Everything from the last build is unchanged: the widget showing the pregnancy week, Undo everywhere, the medicine check and quick time fixes.
```

## Not done

No test, typecheck or simulator run was done for this release (the commit was already merged and gated through its own PRs). The checks above are static (signing, entitlements, binary contents); the new screens have not been exercised on a device. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 55 → 56.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b56-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `tf-attach.log`, `what-to-test.txt`, `load-at-start.log`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. No processes are left running.
