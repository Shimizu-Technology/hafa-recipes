# Håfa Baby family build 1.2.0 (57) TestFlight record

**Build number: 57, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 11.4 right after it and 10.96 when the build started. EAS logged "Incremented buildNumber from 56 to 57". Nothing was cancelled or restarted.

Purpose: put the Lock Screen widget refresh fix (#951), the Lock Screen / Dynamic Island feed controls and Start feed widget button (#952), and the large-text fixes on Leon's and Kami's phones.
Build source commit: `8abe82e2fa49335805a076cbfee9476fd223d401` (`origin/main`, merge of #952; the required minimum). No API deploy was needed: #951 and #952 change only the app.
Previous family build: `1.2.0 (56)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (56)`, `VALID`. This upload is `1.2.0 (57)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0, Node 22.12.0). It took about 9 minutes and succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`hafa-baby-1.2.0.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (57) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (57) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (57) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 56. Widget Info.plist: `NSExtensionPointIdentifier = com.apple.widgetkit-extension`, `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Live Activities: the main app's Info.plist has `NSSupportsLiveActivities = true`. No signing problem and no capability error. The main profile and entitlements did not change (same UUID, `aps-environment: production`, App Group, associated domains, keychain groups `.share` and `.care`). `NSSupportsLiveActivities` is an Info.plist key, and the main profile carries no Live Activity entitlement.
- Timer widget in the appex: the binary contains `BabyTimerAttributes`, `BabyTimerActivity`, `BabyTimerLockScreen`, `BabyTimerWords` and the intents `StartFeedIntent`, `StopFeedIntent`, `SwitchFeedSideIntent` and `UndoFeedTapIntent`, with `Undo the switch, back to ` and `Undo starting the feed`; the intents are also in `Metadata.appintents`. The literals "Switch to " and "Start feed" are 15 bytes or fewer, so Swift builds them from immediates in code and `strings` doesn't list them; the disassembly shows the `Switch t…` and `Start` immediates (`0x7753`/`0x7469`/`0x6863`, `0x7453`).
- Stage-aware strings still present: `Contraction timer`, `Add the birth date in Håfa Baby` (UTF-8), `hafababy://contractions`, `hafababy://kicks`, `Diapers and feeds start once the baby is born.`
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` has the production API `https://recipe-api-x5na.onrender.com` and one Clerk key, `pk_live_…`. The two `pk_test_...` matches are Clerk's own error text ("expected format: pk_test_... or pk_live_..."), not keys.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `8d8b0d87-8bba-441e-a573-dd30c7beb73d`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Lock Screen widget now updates while the phone is locked.
Before this build it could go stale about 10 seconds after locking. Lock your phone for a few minutes, then glance at the Lock Screen widget.

Feed controls on the Lock Screen and Dynamic Island (after the birth only).
Once a birth date is added, starting a feed puts a card on the Lock Screen and in the Dynamic Island:
- Switch: records a side switch at that moment.
- Stop: records the feed's end at that moment.
- Start feed on the medium widget: records a new feed on the next side.
Each tap waits on your phone for 10 seconds with an Undo, which takes it back before it reaches the other phone. While you're expecting, none of this appears.

Bigger text.
At the largest iPhone text size, the running sleep and its End button, the saved row's Undo, and the contraction timer's toast all stay on screen and reachable.

Everything from build 56 is unchanged.
```

## Not done

No test, typecheck or simulator run was done for this release (the commits were already merged and gated through their own PRs). The checks above are static (signing, entitlements, binary contents); the Lock Screen card, Dynamic Island controls, medium widget button and large-text screens have not been exercised on a device. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 56 → 57.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b57-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `asc-wait.log`, `tf-attach.log`, `what-to-test.txt`, `load-at-start.log`). The IPA and its extracted copy were deleted. No ASC key file, `~/.private_keys` directory or `baby-asc-*` directory remains. No processes are left running.
