# Håfa Baby family build 1.2.0 (64) TestFlight record

**Build number: 64, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 27.90 right after it, so the build waited. It read 14.64 about a minute later, under the limit of about 15, and the build started then. EAS logged "Incremented buildNumber from 63 to 64". Nothing was cancelled or restarted.

Purpose: put the #1005 follow-up fixes (issues #996 and #1001) on Leon's and Kami's phones.
Build source commit: `dbfafe550a880db69a85644d6d1d8c832dc52f14` (`origin/main`, the merge of #1005).
Previous family build: `1.2.0 (63)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (63)`, `VALID`. This upload is `1.2.0 (64)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (64) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 63) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (64) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (64) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 63. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` text is Clerk's own "expected format: pk_test_..." error messages.
- Proof this build carries #1005: the bundle contains the new Sync wording from `lib/outbox.ts`. The message is built from a shared prefix and a template, so the bundle holds the pieces, each found as UTF-8:
  - "This baby is no longer available." (the shared prefix)
  - " Tap Retry to finish deleting this " (a stopped delete)
  - " Tap Retry to send this change without the baby link." (other stopped changes)
  - " Tap Retry to keep this " and ", without the baby link." (a stopped "Just me" save)
  - The old whole sentence "This baby is no longer available. Keep your note privately in Journal without the baby link." is no longer stored in one piece.
- `main.jsbundle` SHA-256: `9ef24543c558712f8d2a802c13dbae4ceeb6e0bbee6981af2c4360be3304351b`.

## API gate

- #1005 changes `api/` only in a docstring and a test name, so this build doesn't need a new deploy. I read the Render API once, read-only, at upload time (10:33Z): service `srv-d4l28evgi27c73es0ag0` was live on the #1003 deploy (`592c4ab10`, `dep-dcbsd9oae00c73bbajsg`), and `/health` returned 200.
- The `dbfafe550` deploy was not live by attach time (10:41Z). Render listed no deploy for it, and main's API CI run for `dbfafe550` was still queued. The attach didn't wait for it. This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `56d98707-dd45-4da7-b685-d38bd5729855`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 2 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 64, 63, 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed).
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches). It was written once, then reworded so the Sync line matches #1005, and written again without re-attaching:

```
Photos on milestones and papers.
Remove a photo from a milestone or a paper, then tap Save. The photo should stay gone. If you tap Discard instead, the photo should still be there.

"Just me" stays put.
Mark a moment or a health concern "Just me", then switch to another baby. It should still be "Just me". Try it from a draft you reopened too.

Repeating visits.
Move one visit in a repeating series to a new date. It should show the shots for that date.

Sync wording.
When a "Just me" save or delete stops because its baby moved to the family, Sync now tells you to tap Retry and says what Retry will do.

Please check.
On Today, scroll all the way to the bottom. Tell us whether anything hides behind the quick-log tiles at the bottom, and whether it scrolls smoothly.
```

## Not done

No test, typecheck or simulator run was done for this release; #1005 was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The fixes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 63 to 64.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b64-2026-12-08/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no processes from this release are left running.
