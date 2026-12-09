# Håfa Baby family build 1.2.0 (70) TestFlight record

**Build number: 70, as expected.** `npm ci` ran first. The 1-minute load was 5.26 afterwards, under the limit of about 15, so the build started at 20:03:30 local in one attempt. EAS logged "Incremented buildNumber from 69 to 70". The build took about 11 minutes.

Purpose: put the four doctor-visit and flow batches on Leon's and Kami's phones: #1027 (batch A, doctor visits), #1028 (batch B, photos you can find), #1026 (batch C, plain words) and #1031 (D5, Journal for writing only and a Care logs page).
Build source commit: `ab70fe6d0173e23f2cb1b2a43f54ea7a2d23d348` (`origin/main`, the merge of #1027). It also includes #1024 and #1025, which are docs only.
Previous family build: `1.2.0 (69)`, built from `c596d43a4`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (69)`, `VALID`. This upload is `1.2.0 (70)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (70) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 69) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (70) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (70) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 69. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the bare `pk_live_` and `pk_test_` prefixes also in the bundle are Clerk's own prefix checks, not keys.
- Proof this build carries each batch. Every string below was added by that batch's merge, is absent from `baby-mobile` (tests excluded) at `c596d43a4` (build 69), and was found once in `main.jsbundle`. Strings with a curly apostrophe or a middle dot are stored as UTF-16LE; the rest are UTF-8.
  - A (#1027): "Measurements and shots open on the day of the visit." (`components/visit-measurements.tsx`); "Your own words, kept in your Journal too.", "Saved. Only you can see it, here and in Journal." and "Your words and photos in Journal. A note you keep to yourself shows here only to you." (`components/visit-sections.tsx`); "Offer this clinic and doctor on future visits for this family" (`components/event-fields.tsx`). The new `own_event_id` field name is also in the bundle.
  - B (#1028): "to show here" (from "Add photos of [baby] to show here") and "Hide the photo space on Today" (`components/today-photos.tsx`); "Show on Today" (`app/edit.tsx`, `app/photo.tsx`); "New photo, uploading. It’s on Today." (`app/today-photos.tsx`, UTF-16LE); "Saved · on Today" (`app/edit.tsx`, UTF-16LE).
  - C (#1026): "Hospital call sheet" (`app/contractions.tsx`); "Something else happened" (`app/birth-day.tsx`); "Photos and firsts" (`app/milestones.tsx`); "Something I’m worried about" (`lib/concerns.ts`, UTF-16LE); the newborn Ask starter "Help me write questions for the next visit." (`lib/ask-starters.ts`).
  - D5 (#1031): "Load older logs" and "No matching logs" (`app/care-logs.tsx`); "Opens Care logs" (`components/while-you-slept.tsx`); "Kept on this phone for you. Turning it off hides nothing: every dose stays in Care logs and the doctor summary." (`app/medicine-check.tsx`). Most other Care logs page copy moved from the old Journal tab, so it was in build 69 too and isn't counted.
  - Build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `5fe5218429a53ef16db39238d7265584d85e007908ef816c28fa84520f03bb78`.

## API gate

- #1027 adds the optional `own_event_id` to the API, so this build was attached only after that API was live. At upload (10:13–10:15:36Z on Dec 9), service `srv-d4l28evgi27c73es0ag0` was still live on `c596d43a4`; main's API CI for `ab70fe6d0` was finishing (13 checks passed, 1 running).
- I read the Render API read-only once a minute, with a hard cutoff at 12:15:36Z (upload plus 120 minutes). The poller called `/bin/date` by full path, and the cutoff was checked to parse (`1796818536`) before polling started, so GNU `date` on PATH could not break it. At 10:18:38Z it was live on the #1027 merge itself (`ab70fe6d0`, `dep-dcciku4s728c73e9qsdg`, finished 10:18:17Z), and `/health` returned 200 (checked again at 10:18:45Z). That was about 3 minutes after upload. The build was attached right after.
- This release deployed nothing; Render's auto-deploy of `main` did.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 10:15:36Z on Dec 9, with no server errors this time. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `c025f9f0-7504-47ac-9e8f-9a68656b18bc`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 10:18Z).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 70, 69, 68 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Doctor visits.
"What the doctor said" follows your "New entries start as" setting. A "Just me" note stays on the visit, and only you see it. Kami's own visits don't ask for the baby's weight or shots. Today shows a visit all day. The first-week checkup has "Add to calendar". "Who is it for?" (Me or the baby) sits under the date.

Photos.
With no photos chosen, Today shows "Add photos of [baby] to show here". "Add photos" is in Photos & papers and in the Today photo chooser. Each photo has "Show on Today", and it's offered again after you save. Diaper and rash photos never go on Today. The Welcome card takes several photos.

Plain words.
New names: "Something else happened", "Hospital call sheet", "Photos and firsts" and "Something I'm worried about". Sharing says "Family" or "Just me" everywhere. After the birth, Ask suggests newborn questions.

Journal and Care logs.
Journal now holds only your own writing. Feeds, diapers, sleep and contractions have their own Care logs page.
```

## Not done

No test, typecheck or simulator run was done for this release; each batch was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 69 to 70.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b70-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `upload-finished.txt`, `ship.log`, `render-check.log`, `strings.log`, `strings.py`, `gate.sh`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
