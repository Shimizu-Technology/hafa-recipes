# Håfa Baby family build 1.2.0 (94) TestFlight record

**Build number: 94. State: `VALID`. Group: `Håfa Baby — Leon` (internal only).**

Build source commit: `22ee125e3f08af56162bc97852c5d12c56b7eacc` (the merge of #1306). Previous family build: `1.2.0 (93)`, built from `210c6b473`. Right before upload `origin/main` had moved to `5e772b1b1` (#1307, Ask on the API); nothing in `baby-mobile` changed.

This release follows [build 93's process](../baby-testflight-build-93/result.md) with two differences, both under "Build" below: a longer fastlane timeout, and EAS's build counter set back after a failed first try.

## What's new since build 93

In the app:

- **#1301 and #1306, cover photo.** The baby's page shows the newest photo from a good moment or a first, never a diaper, bottle or visit photo. A parent's cover waits until the server confirms that the photo isn't on any bottle feed.
- **#1302, details.** The baby's page lists the usual formula bottle, feeding, weeks at birth, due date, and girl or boy. A parent's tap opens Edit details at that field.
- **#1303, Units.** Settings > Units has Metric and US, per account on each phone. US regions and territories start on US. Saved records aren't rewritten.
- **#1300, photos on a bottle feed.** A saved bottle takes up to 20 photos in an order the parents choose. Caregivers never see them.

On the API, already live: #1304 (Ask answers time of birth, length, weeks at birth and feeding, and says where to find birth weight and bottle size) and #1305 (migration 077 can apply without 074 to 076). #1300's caregiver bottle delete relies on 077. The release brief says 077 is live in production; this release didn't check the database.

## Could an over-the-air update have delivered this?

**Yes, the app changes.** The runtime fingerprint is the same as build 93's, `5343416b8c2b4f4681de8808d30d9b7859691d51`. It matches in the `publish-update.mjs family --dry-run` output, EAS's "Resolved runtime version" line, and the IPA's `EXUpdates.bundle/fingerprint`. A binary was wanted anyway, and no update was published. A later family update with this fingerprint would reach builds 93 and 94.

Channel `family`, check on launch, wait 0 ms, audience `private-family`: all unchanged. The embedded update is `1094d73e-ea35-4445-b889-5ae0c529a919`.

## Build

- `npm ci` and `npx tsc --noEmit` passed in a clean detached worktree at the source commit.
- Command: `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-94.ipa` (Node 22.14.0).
- **The first try failed** (15:18:03 to 15:37:44 local, Dec 20). The Mac's load stayed above 30 for the full 90-minute wait, so the script built anyway. `xcodebuild -showBuildSettings` then passed fastlane's 3, 6, 12 and 24 second limits, with load around 170. Nothing was compiled or uploaded.
- That try had already moved EAS's counter from 93 to 94. App Store Connect had no build 94, so the counter was set back to 93 with `eas build:version:set` (driven through `expect`, because it has no non-interactive mode) and read back as 93.
- **The second try succeeded** (15:57:37 to 16:10:14 local). It started at load 29.80, with the longer timeout. EAS logged "Incremented buildNumber from 93 to 94".

## IPA checks

IPA SHA-256: `2e3b2ebdcab370997af2acadcc6454f8764b443375f97bb15a315f345619d69e`. `main.jsbundle` SHA-256: `c15fa1df0a917c9743a489bc6dd472c38511be085cc401f6ccb3afb2aa8c1b1c`.

- The signing, profile, entitlement and production-config output matches build 93's line for line (`diff`), apart from the build number and the bundle hash. All three targets are 1.2.0 (94).
- Ten strings from #1300, #1302, #1303 and #1306 are absent from build 93's source and from each merge's first parent, present at `22ee125e3`, and found in the bundle. They include "Move earlier", "Metric (g/kg, cm)", "Nursing and bottle" and `cover_attachment_ids`. #1301 added no text of its own to check.
- The strings build 93's record checked in `main.jsbundle` are still there, except that the usual-bottle help sentence wasn't rechecked. The widget binary's strings weren't rechecked either.

## API gate

The new cover needs `cover_attachment_ids` from #1306's API. Right before upload (06:10:32Z), Render was live on `22ee125e3f` (`dep-dcjkm7lbedkc73bansvg`). `/up` and `/health` returned 200, and an unauthenticated Baby bootstrap returned 401.

## Upload and distribution

- Uploaded with `xcrun altool` and the same EAS-managed App Store Connect key as build 93, finishing at 06:13:31Z on Dec 20 with no errors. It gave the same iOS 26.5 SDK warning (90725) as before. The key was never printed, and its temporary directory was removed.
- Delivery UUID and build id: `654fc236-1e04-4c80-b0f2-9f348a6a22ff`.
- Processing state: **`VALID`** at 06:16:27Z.
- Group: **`Håfa Baby — Leon`** (internal, 2 testers, the app's only group), attached with 204. Internal state `IN_BETA_TESTING`. External state `READY_FOR_BETA_SUBMISSION`, not submitted.
- What to Test was read back and matches:

```
Please update both phones and check that your existing records look right. Use test entries only. If you see the wrong child, stop before saving and tell us which screen you opened.

- Units: Settings > Units has Metric and US, chosen separately on each phone and account. US regions start on US. Baby weights and lengths, and your own weight (like "150.0 lb"), follow the choice. Old records keep their saved values, even if you open and save them again.
- Cover photo: your baby's page shows the newest photo from a good moment or a first. It should never be a diaper, bottle or visit photo.
- Details: your baby's page lists the usual formula bottle, feeding, weeks at birth, due date, and girl or boy. Tap one and Edit details should open at that field, without the page jumping afterwards.
- Bottle photos: open a saved bottle, tap "Add a photo", then try Move earlier and Remove. Only parents see these photos.
- Ask: try "What time was she born?", birth length, weeks at birth and feeding. For birth weight, Ask points to the At birth card. For bottle size, it points to Usual formula bottle.
- Only if a caregiver already has their own phone: they can delete a test bottle, and never see its photos.

Settings shows "1.2.0 (94)" and "Built-in".

Skip anything that could affect real care records. Please don't delete real entries or change family access for testing.
```

## Checks for real phones

[`device-checks.md`](device-checks.md) has steps 79 to 91. None has been run yet.

## Not done

- No simulator or device run, so the new screens haven't been seen on a phone from this build. #1302's landing on a field was tested only with mocked measurements, and #1303 and #1306 merged without a native walkthrough.
- No vitest run for this release; each PR went through its own CI.
- No over-the-air update, App Review submission, external TestFlight submission, production release, API deploy, migration or production database access.

## Teardown

The IPA, its extracted copy, build 94's Xcode archive and the build worktree were deleted. Both build processes were claimed with `dev-lifecycle`, and both have exited. Evidence is kept outside Git at `~/.local/state/verify/baby/release.uVO0uhWV/`.
