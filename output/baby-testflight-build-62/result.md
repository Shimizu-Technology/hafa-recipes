# Håfa Baby family build 1.2.0 (62) TestFlight record

**Build number: 62, as expected.** The load gate held. `npm ci` ran first; it pushed the 1-minute load to 20.92. I polled in the foreground and it read 12.87 about a minute later, so the build started then. EAS logged "Incremented buildNumber from 61 to 62". Nothing was cancelled or restarted.

Purpose: put moments and firsts (#994), visit fixes (#998), the sharing default with journal photos and Care logs (#999), and the birth record (#1000) on Leon's and Kami's phones.
Build source commit: `e71664e2eb4c6fb1d61f539096f162578f44050e` (`origin/main`, the merge of #1000, which also contains #994, #998 and #999).
Previous family build: `1.2.0 (61)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (61)`, `VALID`. This upload is `1.2.0 (62)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0 line, Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (62) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 61) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (62) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (62) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 61. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key.
- Proof this build carries #994, #998, #999 and #1000: the bundle contains these strings, each taken from the source.
  - #994: "Moment" (`lib/moments.ts`, the Add tile and the Journal title), "A photo and a line, shared with family" (the Add tile hint), "Add a first" (`app/milestones.tsx`) and "Also show to caregivers" (`lib/moments.ts`).
  - #999: "Shared with family" (the write screen and Settings), "New entries start as" (Settings → Sharing) and "Care logs" (the Journal filter).
  - #1000: "Add more from the hospital papers" (`app/birth.tsx`), "Birth record" and "Birth record saved." (`app/birth-record.tsx`).
  - #998: "Appointment unavailable. This shot stays in Well visits & shots." (`components/visit-sections.tsx`).
- `main.jsbundle` SHA-256: `f3bf50b0d752b72434dcc68ade04e9a2cd1b72267e7d0ef43abf3b0fe93fda4a`.

## API gate

- #999 and #1000 change `api/`. At upload time (06:49Z), Render service `srv-d4l28evgi27c73es0ag0` was still live on the #999 deploy (`1e48497b1`). Main's CI for `e71664e2e` was still running, so the build was uploaded but not attached.
- The `e71664e2e` deploy `dep-dcbqoi5g1s2s73e8jcig` went live at 07:07:42Z, about 18 minutes after upload. `/health` returned 200. The build was attached after that. I checked read-only through the Render API; this release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `27124ab1-5625-44bc-bf53-1ad7517a0d86`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 10 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Moments and firsts.
Save a quick Moment, a photo and a line, from Add or from Today. In Milestones, tap "Add a first" to record one of your own, like a first bath. Milestones can have photos now. On a Moment or a milestone, "Also show to caregivers" lets a caregiver see it too. It is off unless you turn it on.

Sharing.
New entries start as "Shared with family". When you write one, you can see that choice and change it. To change where your new entries start, go to Settings → Sharing → "New entries start as". Each of you sets this for yourself.

Journal.
From Add, a journal photo takes 3 taps. Journal now shows photo thumbnails. Care history has moved: it is now the Care logs filter in Journal.

Birth record.
There is one "Baby's here" path. It has an optional section, "Add more from the hospital papers": hospital, Apgar, blood type, screenings and going-home weight. The baby's profile has a Birth record where you can keep photos or PDFs of the hospital papers. Caregivers don't see it.

Visit fixes.
On a repeating appointment, each date now shows only that day's shots. Papers you remove stay removed.

Please check.
On Today, scroll all the way to the bottom. Tell us whether anything hides behind the quick-log tiles at the bottom, and whether it scrolls smoothly.
```

## Not done

No test, typecheck or simulator run was done for this release; #994, #998, #999 and #1000 were gated through their own PRs. The checks above are static (signing, entitlements and binary contents). None of the new screens were tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 61 to 62.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b62-2026-12-08/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `render-wait.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no processes are left running.
