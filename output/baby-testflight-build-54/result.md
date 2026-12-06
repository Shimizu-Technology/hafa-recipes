# Håfa Baby family build 1.2.0 (55) TestFlight record

**Heads-up on the number: this release was planned as build 54 but is build 55.** EAS's remote counter (`appVersionSource: "remote"`, `autoIncrement`) bumped 53 → 54 when my first build attempt started. I stopped that attempt about a minute in, because the 1-minute load average had spiked to about 18 from `npm ci` and the brief said to wait. The counter had already moved, so the real build was "Incremented buildNumber from 54 to 55". Nothing from the first attempt was built or uploaded, and App Store Connect has no build 54. I did not reset the counter (the brief said no EAS changes). The next build will be 56.

Purpose: put the stage-aware widget (#938), Undo everywhere, the medicine double-dose check, quick time fixes and the privacy hardening on Leon's and Kami's phones.
Build source commit: `383ad6e6d1b577814f533925ece39e982ef78b97` (`origin/main`, merge of #938; the required minimum).
Previous family build: `1.2.0 (53)` (6381d2ae).

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (53)`, `VALID`. This upload is `1.2.0 (55)` (see the note at the top).

## Build

- `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` from `baby-mobile` (eas-cli 19.1.0, Node 22.12.0 after `npm ci`). The `eas` nodenv shim wasn't needed. The 1-minute load was about 14 when the real build started and 18 after it finished. It took about 11 minutes and succeeded on the first real attempt. EAS production environment variables were read, not changed.

## IPA verification (`hafa-baby-1.2.0.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (55) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged from build 53) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (55) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (55) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`.
- Widget binary has the #938 stage-aware strings: `Contraction timer`, `Add the birth date in Håfa Baby`, the links `hafababy://contractions` and `hafababy://kicks`, the labels "Open the contraction timer" and "Open the kick counter", and the timeline fields `week`, `daysToGo`, `contractions`, `lastContraction`. Swift keeps strings of 15 bytes or fewer as inline constants, so `strings` doesn't list two of the phrases from the brief: "Kick counter" shows up as the immediate `mov`/`movk` sequence `0x694b 0x6b63 0x6320 0x756f` ("Kick cou") in the disassembly, and "days to go" is assembled at runtime from `day`, `s` and ` to go` (the source line is `"\(left) day\(left == 1 ? "" : "s") to go"`), so the full phrase isn't a stored string. Widget Info.plist: `NSExtensionPointIdentifier = com.apple.widgetkit-extension`, `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: App Group, `aps-environment: production`, associated domains and Sign in with Apple are unchanged. Its keychain groups list `.share` and `.care`.
- Production config: `EXConstants.bundle/app.config` has `extra.healthAudience: "private-family"`. `main.jsbundle` has the production API `https://recipe-api-x5na.onrender.com` and one Clerk key, `pk_live_…` (no `pk_test_` key). `People to call` is still in the bundle.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `e1ba7abd-1428-4b32-8b99-6c9d86d91b82`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (under 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal). Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Widget now follows where you are (expecting vs. born).
While Kami is expecting, the widget shows the week and day, days to go, and the latest contractions. The medium widget has two buttons, Contraction timer and Kick counter. Each only opens that screen in the app. Neither records anything by itself.
There are no diaper or feed buttons before the birth date is added, and the server refuses them even from an old widget.
To try it: look at the Home Screen and Lock Screen widgets, then tap Contraction timer.
Once a birth date is added, the widget switches to diapers and feeds. Wet, Dirty and Both each log one diaper. For 10 seconds you get a big Undo that takes it back.

Undo everywhere in the app.
Every log, finish and delete now shows an Undo bar for 8 seconds (20 with VoiceOver). It never appears right where you tapped, so a double tap can't undo by accident.
Tap the bar's text to open and fix the entry.
A new log stays on your phone during those seconds, so undoing it never shows up on the other phone.
To try it: log something, tap Undo, then check the other phone shows nothing.

Medicine double-dose check. Logging the same medicine within 30 minutes asks first.

Quick time fixes. Each entry's time has 30, 15 and 5 minutes earlier and 5 minutes later. The time choices include 10 and 20 min ago.

Privacy hardening for exports and caregiver roles. Nothing visible.
```

## Not done

No test, typecheck or simulator run was done for this release (the commit was already merged and gated through its own PRs). The widget has not been exercised on a device; the checks above are static (signing, entitlements, binary contents). No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 53 → 54 → 55 (see the top).

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b54-2026-12-06/` (both `eas-build*.log` files, `altool-upload.log`, `asc-wait.log`, `tf-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and the disassembly dump were deleted. No ASC key file or `baby-asc-*` directory remains. No processes are left running.
