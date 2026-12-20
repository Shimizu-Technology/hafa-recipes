# Håfa Baby family build 1.2.0 (96) TestFlight record

**Build number: 96. State: `VALID`. Group: `Håfa Baby — Leon` (internal only).**

Build source commit: `b11d31384d5cb9739f0abe79b21aead56d26b497` (the merge of #1320), still the head of `origin/main` right before upload. Previous family build: `1.2.0 (95)`, built from `eea3266a6`.

This release follows [build 95's process](../baby-testflight-build-95/result.md), with a longer wait for the Mac's load (see Build).

## What's new since build 95

In the app:

- **#1315 and #1316, Stats by day.** Stats opens on Today, with arrows to yesterday and any earlier day. Last 24 hours has its own card. Week and Month show milk in bottles per day, a tapped bar opens its day, and lists start with their total. Growth now follows the day's numbers.
- **#1312, growth charts from age 2.** CDC charts for weight, standing height and BMI, from the second birthday to the twentieth.
- **#1313 and #1314, older children.** From age 4, Today and Tracker lead with visits, photos and growth. Past the CDC five-year checklist, Firsts & memories opens on saved milestones. A milestone's date stays between birth and today. A baby's age reads in weeks until 2 months.
- **#1317, adding a child.** Name and birthday come first. An older child has a Next visit row, and height is asked for as standing height from age 2.
- **#1318, spit-up and vomiting.** Type, size, the feed it followed, green or yellow, blood, and photos from parents. Warning signs show when to call the pediatrician, with AAP sources. Spit-ups are in Stats, Last 24 hours and the doctor summary, and are never taken off what was fed.
- **#1320, spit-up read errors.** It merged while this release waited for the Mac, so the build moved from `a5576464f` to include it. A failed read of spit-up history now offers a retry. The repeat-vomiting reminder no longer counts an entry deleted on another phone.

On the API, already live: **#1319**, which stores and counts spit-ups. **#1311** (video uploads, flag off; migration 078 not applied) also merged in this range; this build doesn't use it. The release brief says migration 079 is live in production; this release didn't check the database.

## Could an over-the-air update have delivered this?

**Yes, the app changes.** The runtime fingerprint is the same as build 95's (and 93's and 94's), `5343416b8c2b4f4681de8808d30d9b7859691d51`. It matches in the `publish-update.mjs family --dry-run` output, EAS's "Resolved runtime version" line, and the IPA's `EXUpdates.bundle/fingerprint`. No update was published. A later family update with this fingerprint would reach builds 93 to 96.

Channel `family`, check on launch, wait 0 ms, audience `private-family`: all unchanged. The embedded update is `d60a4bca-c8c4-4635-8d9f-9d58f54156ac`.

## Build

- `npm ci` and `npx tsc --noEmit` passed in a clean detached worktree at the source commit.
- Command: `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=300 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-96.ipa` (Node 22.14.0).
- **The load never fell below 30.** From 02:48 to 05:04 local on Dec 21 it ranged from 103 to 595. Builds 94 and 95's script built anyway after 90 minutes, so this one then waited only for a dip below 120.
- It succeeded on the first try, 05:16:56 to 05:42:53 local, starting at load 111.57.
- EAS logged "Incremented buildNumber from 95 to 96". The counter didn't need a reset.

## IPA checks

IPA SHA-256: `857a7fd35fe63f5f5694f73122023d04bfab0f7acf5497bccbe24b7ddeb42018`. `main.jsbundle` SHA-256: `441fd8f9e2c594b8d91fe09897152fc26134d828869a554ec051a8f8b44dd70c`.

- The signing, profile, entitlement and production-config output matches build 95's line for line (`diff`), apart from the build number and the bundle hash. All three targets are 1.2.0 (96).
- 28 strings from the eight app PRs are absent from build 95's source and from each merge's first parent, present at `b11d31384`, and found in the bundle. They include "Last 24 hours", "tap a day for its totals", "2 years and older", "CDC checklist history", "Choose their birthday.", "After which feed?" and "Try loading spit-ups again".
- The strings build 95's record checked in `main.jsbundle` are still there, including its five new ones. The widget binary's strings weren't rechecked.

## API gate

Spit-up needs #1319's API. Right before upload (19:43:32Z on Dec 20), Render was live on `58daf2845c` (#1319, `dep-dcjvnhvf3r2c7394c3j0`). `/up` and `/health` returned 200, and an unauthenticated Baby bootstrap returned 401. No spit-up was saved against production.

## Upload and distribution

- Uploaded with `xcrun altool` and the same EAS-managed App Store Connect key as build 95, finishing at 19:47:55Z on Dec 20 with no errors. It gave the same iOS 26.5 SDK warning (90725) as before: from April 2027, uploads need the iOS 27 SDK. The key was never printed, and its temporary directory was removed.
- Delivery UUID and build id: `e4ad5166-f59b-4315-9e1a-cd0c8b2289ea`.
- Processing state: **`VALID`** at 19:50:35Z.
- Group: **`Håfa Baby — Leon`** (internal, 2 testers, the app's only group), attached with 204. Internal state `IN_BETA_TESTING`. External state `READY_FOR_BETA_SUBMISSION`, not submitted.
- What to Test was read back and matches:

```
Please update both phones and check that your existing records look right. If you see the wrong child, stop before saving and tell us which screen you opened. Use test entries and delete them afterwards, unless a line says otherwise.

- Stats: open Tracker > Stats. It now opens on Today, with Last 24 hours beside it. Tap the back arrow for yesterday's feeds and milk, or the date to jump to any day.
- Week and Month: milk in bottles now has its own bar for each day. Tap a bar to open that day. Growth is below the numbers.
- Spit-up: Add > Spit-up. Choose spit-up or vomit, how much, and the feed it came after. Set an earlier time in Date and time. Green or yellow, or blood, shows when to call your pediatrician. What your baby drank never changes.
- Don't wait on the app if your baby seems unwell. Call your pediatrician.
- Doctor summary: share the PDF and check that the day table, now with Spit-ups, fits the page.
- Your older child: Settings > Add a child > Already born, then a name and birthday. From age 4, Today and Tracker lead with visits, photos and growth, and show the next visit.
- Growth from age 2: standing height, and CDC charts for height, weight and BMI.
- Firsts & memories, once your child is past 5: Add a milestone, dated any day from birth to today.

The checks from builds 94 and 95 still apply.

Settings shows "1.2.0 (96)" and "Built-in".

Please don't delete real entries or change family access for testing.
```

## Checks for real phones

[`device-checks.md`](device-checks.md) has steps 99 to 121. Earlier steps still apply, with the corrections listed there. None of the new steps has been run yet.

## Not done

- No simulator or device run, so none of these screens has been seen on a phone from this build. The PRs also skipped their native walkthroughs, apart from a partial one on #1312's baseline, because of the Mac's load.
- The doctor summary's day table, now wider with Spit-ups, wasn't rendered. Review flagged possible clipping; step 112 checks it.
- The "when to call" wording for spit-up still needs a clinician's review before any public release.
- No vitest run for this release; each PR reports its own.
- No over-the-air update, App Review submission, external TestFlight submission, production release, API deploy, migration or production database access.

## Teardown

The IPA, its extracted copy, build 96's Xcode archive and the build worktree were deleted. The build process was claimed with `dev-lifecycle` and has exited. Evidence is kept outside Git at `~/.local/state/verify/baby/release.BTxXZP5v/`.
