# Håfa Baby family build 1.2.0 (95) TestFlight record

**Build number: 95. State: `VALID`. Group: `Håfa Baby — Leon` (internal only).**

Build source commit: `eea3266a68837d308b47d621748e44f17952b31e` (the merge of #1309), still the head of `origin/main` right before upload. Previous family build: `1.2.0 (94)`, built from `22ee125e3`.

This release follows [build 94's process](../baby-testflight-build-94/result.md). fastlane's `xcodebuild` settings timeout was raised again, from 120 to 300 seconds.

## What's new since build 94

In the app, **#1309, Growth in Stats**. After birth, Growth is the first section in Tracker > Stats:

- It shows the latest weight, length and head circumference in the viewer's units, each with its date.
- Each reading shows its change since the one before, counting measurements at birth. Two readings on one day say "on the same day".
- "Add measurement" opens the existing sheet, and a new reading shows immediately.
- Tapping a reading opens Growth charts.

On the API, already live and not dependent on this build: **#1307**. Ask can answer a parent from their own Birth day timeline, and knows the name of the baby's doctor.

## Could an over-the-air update have delivered this?

**Yes.** The runtime fingerprint is the same as build 94's (and 93's), `5343416b8c2b4f4681de8808d30d9b7859691d51`. It matches in the `publish-update.mjs family --dry-run` output, EAS's "Resolved runtime version" line, and the IPA's `EXUpdates.bundle/fingerprint`. No update was published. A later family update with this fingerprint would reach builds 93, 94 and 95.

Channel `family`, check on launch, wait 0 ms, audience `private-family`: all unchanged. The embedded update is `2da03133-8f7c-4397-8170-d48388f6c4eb`.

## Build

- `npm ci` and `npx tsc --noEmit` passed in a clean detached worktree at the source commit.
- Command: `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=300 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-95.ipa` (Node 22.14.0).
- It succeeded on the first try, 17:44:25 to 17:53:14 local on Dec 20. It waited one minute for the Mac's load to fall from 38.99 to 25.46.
- EAS logged "Incremented buildNumber from 94 to 95". The counter didn't need a reset.

## IPA checks

IPA SHA-256: `64ba4ef0a6a9d41a92f18eba11b8dbaa501a6a3e182b00ceaaf586c251c823ee`. `main.jsbundle` SHA-256: `7f27397e0b880b24496ec2e3abf68813d341536c3a3c5d7d92370869c7ab017e`.

- The signing, profile, entitlement and production-config output matches build 94's line for line (`diff`), apart from the build number and the bundle hash. All three targets are 1.2.0 (95).
- Five strings from #1309 are absent from build 94's source and from the merge's first parent, present at `eea3266a6`, and found in the bundle: "Add measurement", "Loading measurements…", "Measurements are unavailable right now.", "No measurements yet." and the test ID `growth-readings`.
- The strings build 94's record checked in `main.jsbundle` are still there, including its ten new ones and the usual-bottle help sentence it skipped. The widget binary's strings weren't rechecked.

## API gate

#1309 needs no API change. Right before upload (07:53:39Z), Render was live on `5e772b1b1f` (#1307, `dep-dcjn7hm7bikc73f8rneg`), so both Ask changes were in production. `/up` and `/health` returned 200, and an unauthenticated Baby bootstrap returned 401. Ask itself wasn't tried against production.

## Upload and distribution

- Uploaded with `xcrun altool` and the same EAS-managed App Store Connect key as build 94, finishing at 07:56:41Z on Dec 20 with no errors. It gave the same iOS 26.5 SDK warning (90725) as before: from April 2027, uploads need the iOS 27 SDK. The key was never printed, and its temporary directory was removed.
- Delivery UUID and build id: `14513be4-fe0f-4b09-b61d-e33a137c7dfe`.
- Processing state: **`VALID`** at 08:01:28Z.
- Group: **`Håfa Baby — Leon`** (internal, 2 testers, the app's only group), attached with 204. Internal state `IN_BETA_TESTING`. External state `READY_FOR_BETA_SUBMISSION`, not submitted.
- What to Test was read back and matches. Note: its Add measurement line doesn't say to date the test reading now; a backdated reading won't show as the latest. device-checks.md step 95 is the authoritative wording (dated now); the TestFlight text was left as uploaded.

```
Please update both phones and check that your existing records look right. Use test entries only. If you see the wrong child, stop before saving and tell us which screen you opened.

- Growth in Stats: open Tracker > Stats. Growth is now the first section, with your baby's latest weight, length and head circumference, the date of each, and the change since the reading before it. Measurements at birth count. Numbers follow your Units setting.
- Two readings on one day: the change says "on the same day".
- Add measurement: tap it in Growth, save a test reading, and it should show in Stats right away. Delete the test reading afterwards.
- Tap any reading to open Growth charts.
- Ask, parents only: ask about your own Birth day timeline, such as "When did we check in at the hospital?" It answers from what you saved.
- Ask also knows the name of your baby's doctor, if you saved one.

The Units, cover photo, details and bottle photo checks from build 94 still apply.

Settings shows "1.2.0 (95)" and "Built-in".

Skip anything that could affect real care records. Please don't delete real entries or change family access for testing.
```

## Checks for real phones

[`device-checks.md`](device-checks.md) has steps 92 to 98. Build 94's steps 79 to 91 still apply on build 95. None of the new steps has been run yet.

## Not done

- No simulator or device run, so Growth in Stats hasn't been seen on a phone from this build. #1309 also merged without a native walkthrough.
- No vitest run for this release; #1309's own PR reports a full pass.
- No over-the-air update, App Review submission, external TestFlight submission, production release, API deploy, migration or production database access.

## Teardown

The IPA, its extracted copy, build 95's Xcode archive and the build worktree were deleted. The build process was claimed with `dev-lifecycle` and has exited. Evidence is kept outside Git at `~/.local/state/verify/baby/release.GBY8pdav/`.
