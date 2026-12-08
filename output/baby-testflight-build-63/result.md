# Håfa Baby family build 1.2.0 (63) TestFlight record

**Build number: 63, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 8.85 right after it, under the limit of about 15, so the build started then. EAS logged "Incremented buildNumber from 62 to 63". Nothing was cancelled or restarted.

Purpose: put Photos & papers (#1003, issue #990) on Leon's and Kami's phones.
Build source commit: `592c4ab1027ede8156c5c202a20919f5f836ca83` (`origin/main`, the merge of #1003).
Previous family build: `1.2.0 (62)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (62)`, `VALID`. This upload is `1.2.0 (63)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (63) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 62) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (63) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (63) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 62. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` text is Clerk's own "expected format: pk_test_... or pk_live_..." error message.
- Proof this build carries #1003: the bundle contains these strings, each taken from the source.
  - "Photos & papers" (`app/photos.tsx`, the screen title and the Today and baby-page rows).
  - "Looking for photos and papers…" (`app/photos.tsx`, the loading label). Hermes stores it as UTF-16 because of the ellipsis, so it was found as UTF-16, not with `strings`.
  - "Go to the entry" (`app/photo.tsx`).
  - "Every photo and paper, in one place" (the Today row) and "Every photo and paper saved for this baby" (the baby's page row).
- `main.jsbundle` SHA-256: `91f851fb440f4e2140387d1ee5b20e2f4680eaec1f20767e1e24e5f006da7f2b`.

## API gate

- #1003 changes `api/` (the `files=true` filter on `GET /records`, which the page needs). At upload time (08:48Z), Render service `srv-d4l28evgi27c73es0ag0` was still live on the #1000 deploy (`e71664e2e`), and main's CI for `592c4ab10` was still running, so the build was uploaded but not attached.
- The `592c4ab10` deploy `dep-dcbsd9oae00c73bbajsg` went live at 09:00:04Z, about 12 minutes after upload. `/health` returned 200. The build was attached after that. I checked read-only through the Render API; this release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `83d55365-07a7-4c9b-b9d3-fc459b8685a6`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 2 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 63, 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Photos & papers.
Each baby now has one Photos & papers page. Open it from the bottom of Today, or from the baby's page. It shows every photo and paper saved for that baby: the birth record, visits, moments, milestones, diapers, health concerns and journal.

Filters.
At the top, choose All, Photos or Papers. When there is more than one place, you can also choose where the items came from. Tap an item to open it, then tap "Go to the entry" to see the entry it was saved on.

Caregivers.
A caregiver sees only their own photos and the moment and milestone photos you chose to show them. They don't see photos or papers from anywhere else.

Please check.
On Today, scroll all the way to the bottom. Tell us whether anything hides behind the quick-log tiles at the bottom, and whether it scrolls smoothly.
```

## Not done

No test, typecheck or simulator run was done for this release; #1003 was gated through its own PR. The checks above are static (signing, entitlements and binary contents). Photos & papers was not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 62 to 63.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b63-2026-12-08/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `render-wait.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no processes are left running.
