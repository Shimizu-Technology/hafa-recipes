# Håfa Baby family build 1.2.0 (58) TestFlight record

**Build number: 58, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 97 and wouldn't settle for about 10 minutes. I polled in the foreground until it was 11.35, then started the build (load at start 31 and falling, 14 at the end). EAS logged "Incremented buildNumber from 57 to 58". Nothing was cancelled or restarted.

Purpose: put the "a tap never moves what's around it" work (#958 and its review fixes), the widget diaper Undo placement (#953) and the double-tap reminder dismiss guard into Leon's and Kami's phones.
Build source commit: `c0f5232239ad07363f363c080531883fcc8df766` (`origin/main`, merge of #958; the required minimum). No API deploy was needed: everything here is app-only.
Previous family build: `1.2.0 (57)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (57)`, `VALID`. This upload is `1.2.0 (58)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0, Node 22.12.0). It took about 10 minutes and succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (58) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 57) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (58) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (58) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile, portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 57. Widget Info.plist `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`; `aps-environment = production`, same App Group, keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) has the production API `https://recipe-api-x5na.onrender.com` once and one Clerk key, `pk_live_…`; no `pk_test_` key.
- Proof this build carries #958: the bundle contains the string `Dismisses this` (the new reminder Dismiss guard), which is not in `baby-mobile/components/due-reminders.tsx` at build 57's commit `8abe82e2f`. It also contains the new sync-line strings `Saved on this phone · syncing`, `Saved on this phone · offline`, `Sign-in needed to sync` (the `SyncStatus` strings; the dotted ones are stored UTF-16 in Hermes), and `Take one back`. Grepping for `only="line"` or the name `SyncStatus` isn't possible: Hermes bytecode strips JSX props and source names. "Nothing to undo yet" isn't in this app; it's not in the source. I did not compare bundle hashes (build 57's IPA wasn't kept). The widget binary has the diaper Undo wording (`Wet and dirty logged`); the Swift symbol `undoOnTop` is stripped, so the widget placement change itself is not directly visible in the binary.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `d105315e-a1f2-4ac4-8f54-fcb75274ecf2`. Same iOS 26.5 SDK warning (90725) as earlier builds. The first script run's polling hit a transient "fetch failed" after the upload had already succeeded; I re-ran only the wait, attach and What to Test steps (no second upload).
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Buttons stay put when you tap.
On the kick counter, the big button no longer moves or grows after the first tap. The "Saved on this phone" line now sits below the buttons, and "Take one back" and "Finish" show from the start, greyed out until the first movement. The contraction timer's Start/Stop button keeps the same size and place. Sync problems such as "Sign-in needed" show near the top of the contraction screen. Other screens keep a small space for the sync line so it can't push things down.
Try tapping the kick counter quickly several times: each tap should add one.

Widget diaper Undo.
After Wet or Dirty, Undo appears in the bottom half. After Both, it appears in the top half, away from where you tapped.

Dismissing a reminder.
A quick double tap now dismisses only one.

Everything from build 57 is unchanged, including the Lock Screen widget staying current while locked.
```

## Not done

No test, typecheck or simulator run was done for this release (the commits were already merged and gated through their own PRs). The checks above are static (signing, entitlements, binary contents); the kick counter's and contraction timer's new layout, the widget Undo placement and the reminder double-tap have not been exercised on a device from this build. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 57 → 58.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b58-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `asc-wait.log`, `tf-attach.log`, `what-to-test.txt`, `load-at-start.log`). The IPA and its extracted copy were deleted. No ASC key file, `~/.private_keys` directory or `baby-asc-*` directory remains. No processes are left running.
