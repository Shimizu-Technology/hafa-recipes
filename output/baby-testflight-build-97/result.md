# Håfa Baby family build 1.2.0 (97) TestFlight record

**Build number: 97. State: `VALID`. Group: `Håfa Baby — Leon` (internal only).**

Build source commit: `f0c5f1b315e7d9bcf2f6c236f7afc8dd7c904f9b` (the merge of #1325), still the head of `origin/main` right before upload. Previous family build: `1.2.0 (96)`, built from `b11d31384`.

This release follows [build 96's process](../baby-testflight-build-96/result.md). The brief named `a8c7b7514` (#1324) as the earliest allowed source. #1325 merged while the build was still waiting for the Mac's load, so the source moved to `f0c5f1b31` before compiling started.

## What's new since build 96

In the app:

- **#1321, feed taps reach the other phone.** Switch, pause and stop, from the app or the Lock Screen, now get to the other phone reliably. Undo holds are shorter. A send keeps going when the parent leaves the app or locks the phone right after tapping: it runs as an iOS background task, and if the locked phone can't save the result, it retries with the same tap instead of giving up. Lock Screen taps are delivered by a background upload. After 30 minutes paused, the feed card says "Still feeding?" and asks the parent to open Håfa Baby to resume or finish.
- **#1324, Live Activity push tokens.** A feed card now starts with `pushType: .token`. The phone registers the card's token with the API once the feed's start has synced, and sends it again when the token rotates. Failed registrations retry after 5, 20, 60 and 180 seconds, then only on a later confirmed sync or tap, at most once per 15 minutes. If iOS gives no token, the card starts without one, as before.
- **#1325, long-press menus on Tracker's day list.** Holding a feed, diaper or sleep row opens a menu with Edit and Delete. A feed also offers Spit up after this: Small spit-up saves at once, with Undo, and More details… opens the form. A sleep that's still running offers Finish sleep now and Edit. A plain tap still opens the entry.

On the API, already live: **#1322**, which takes and stores the cards' push tokens. Sending pushes stays off until an APNs key is set, `BABY_LIVE_ACTIVITY_PUSH_ENABLED` is turned on and migration 080 is applied. Until then the token registration answers a retryable 503, and the other phone's card catches up when that phone syncs, as before.

## Push Notifications entitlement

ActivityKit push tokens need `aps-environment`. It was already in place, so nothing was changed in the Developer portal or in EAS:

- `expo-notifications` adds `aps-environment` to the app. `app.config.ts`, `eas.json` and the config plugins are unchanged since build 96.
- Build 96's main app was already signed with `aps-environment: production`, so the App ID (`com.shimizutechnology.hafababy`, team `4T358A5S74`) and its profile already had Push Notifications.
- In build 97, the main profile (`Hafa Baby App Store Complete 20261020 Main`) carries `aps-environment: production`, and the signed entitlements match build 96's (see IPA checks). `EXPO_NO_CAPABILITY_SYNC=1` stayed set, and signing succeeded.

## Could an over-the-air update have delivered this?

**No.** #1321 and #1324 change native code, so the runtime fingerprint changed, as expected: from `5343416b8c2b4f4681de8808d30d9b7859691d51` (builds 93 to 96) to `79babc9f768da197c73907f98e6924631a7f6220`. It matches in the `publish-update.mjs family --dry-run` output, EAS's "Resolved runtime version" line and the IPA's `EXUpdates.bundle/fingerprint`. #1325 is JS only and didn't change it. No update was published. A later family update with this fingerprint would reach build 97 only.

Channel `family`, check on launch, wait 0 ms, audience `private-family`: all unchanged. The embedded update is `7ea38777-6966-45d3-8d70-72238c8d4c6f`.

## Build

- `npm ci` and `npx tsc --noEmit` passed in a clean detached worktree, first at `a8c7b7514` and again at `f0c5f1b31` after the move.
- Command: `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=300 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-97.ipa` (Node 22.14.0).
- **The load was high.** From 09:03 local on Dec 21 the 5-minute load rose from 228 to a peak of 423 around 10:10. The script waited for it to fall below 80, or below 130 after 45 minutes. It started at 10:27:09 with the 5-minute load at 129 (1-minute 60).
- It succeeded on the first try, 10:27:09 to 10:37:48 local.
- EAS logged "Incremented buildNumber from 96 to 97". The counter didn't need a reset.

## IPA checks

IPA SHA-256: `d0901ba0f4141b940c8342ba4ce92e03c7f17b7bb6a3353610601b25e72a7a16`. `main.jsbundle` SHA-256: `1a212ab40c5785c85a57b57223e1836add576320f132d5138d02dc370c7a42dc`.

- The signing, profile, entitlement and production-config output matches build 96's line for line (`diff`), apart from the build number and the bundle hash. That includes the same three profiles, `aps-environment: production` on the main app, the keychain and app groups, and `NSSupportsLiveActivities`. All three targets are 1.2.0 (97).
- 13 strings from the three app PRs are absent from build 96's source and from each merge's first parent, and present at `f0c5f1b31`.
  - In `main.jsbundle`: `beginLeaveBackgroundTask` and `endLeaveBackgroundTask` (#1321), `registerFeedCards` (#1324), and "Small spit-up", "More details…", "Finish sleep now" and `ExpoRouterNativeLinkPreview` (#1325).
  - In the app and widget binaries: "Håfa Baby leave sync", `BabyTimerBackgroundSubscriber` and the widget's "Open Håfa Baby to resume or finish" (#1321). Also `apns_environment`, `api/v1/baby/care/live-activities/` and the `BabyLiveActivityPush` type (#1324). Two shorter literals from #1324 (`push_token`, "Håfa Baby card") can't be found by searching, because Swift stores strings of 15 bytes or fewer inside the code; the type name was checked instead.
- Expo Router's native link-preview module, which #1325's menu needs, is in the main executable.
- The strings that build 96's record checked in `main.jsbundle` are all still there, including its 28 new ones (102 in all).

## API gate

#1324 needs #1322's API, and #1325 uses the spit-up API from #1319. Right before upload (00:38:39Z on Dec 21), Render was live on `708c1b0a7b` (#1322, `dep-dck5hhtbedkc73bt95dg`), which includes #1319. `/up` and `/health` returned 200. An unauthenticated Baby bootstrap and an unauthenticated `PUT /api/v1/baby/care/live-activities/{id}` both returned 401. Nothing was saved against production, and the database wasn't checked, so whether migration 080 is applied wasn't confirmed here. #1322 says it isn't applied anywhere yet.

## Upload and distribution

- Uploaded with `xcrun altool` and the same EAS-managed App Store Connect key as build 96, finishing at 00:41:22Z on Dec 21 with no errors. It gave the same iOS 26.5 SDK warning (90725) as before: from April 2027, uploads need the iOS 27 SDK. The key was never printed, and its temporary directory was removed.
- Delivery UUID and build id: `343308f5-1cd0-4169-a101-26f1bd45678c`.
- Processing state: **`VALID`** at 00:44:06Z.
- Group: **`Håfa Baby — Leon`** (internal, 2 testers, the app's only group), attached with 204. Internal state `IN_BETA_TESTING`. External state `READY_FOR_BETA_SUBMISSION`, not submitted.
- What to Test was read back and matches:

```
Please update both phones and check that your existing records look right. If you see the wrong child, stop before saving and tell us which screen you opened. Use a test feed and delete it afterwards.

- Two phones: start a test feed on one phone. On the other phone, switch sides, then pause, then stop it. After each tap, check both phones: the feed in the app and the card on the Lock Screen should show the same thing once each phone has synced.
- Lock right away: tap Switch or Pause, then lock the phone straight away. Open the app on the other phone. It should show the change.
- Lock Screen buttons: pause, resume and stop from the Lock Screen card. The app should show the same when you open it, on this phone and the other one.
- Paused for a while: pause a test feed and leave it for 30 minutes. The card should then ask "Still feeding?" and tell you to open Håfa Baby to resume or finish. Stop it when you're done.
- Hold a feed, diaper or sleep on the Tracker day list for a menu: Edit, Spit up after this (Small spit-up saves at once with Undo), Delete. A plain tap still opens it.
- For now the other phone's Lock Screen card catches up when that phone syncs, as before. Instant updates on a locked phone come later, once we turn them on at our end.

The checks from builds 94 to 96 still apply.

Settings shows "1.2.0 (97)" and "Built-in".

Please don't delete real entries or change family access for testing.
```

## Checks for real phones

The What to Test lines above are this build's new checks. #1321's PR lists the detailed two-phone cases (Undo timing, Control Center, the medium widget). There's no new `device-checks.md`. [Build 96's steps](../baby-testflight-build-96/device-checks.md) and the earlier lists it points to still apply, with its version line now reading "Håfa Baby · 1.2.0 (97) · Built-in". None of the new checks has been run yet.

## Not done

- No simulator or device run, so none of these changes has been seen on a phone from this build. #1321 and #1324 left their two-phone checks for TestFlight.
- No push was sent. That needs migration 080, the APNs key and the flag, which are Leon's to turn on. The two-phone push check in #1324's PR waits for them.
- No vitest run for this release; each PR reports its own.
- No over-the-air update, App Review submission, external TestFlight submission, production release, API deploy, migration or production database access.

## Teardown

The IPA, its extracted copy, build 97's Xcode archive and the build worktree were deleted. The build script was claimed with `dev-lifecycle` and has exited. A first run of the script was stopped by this session during its load wait, before compiling, to move the source to `f0c5f1b31`. Evidence is kept outside Git at `~/.local/state/verify/baby/release.fcoeaTJS/`.
