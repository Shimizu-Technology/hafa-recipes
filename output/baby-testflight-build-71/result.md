# Håfa Baby family build 1.2.0 (71) TestFlight record

**Build number: 71, as expected.** `npm ci` ran first. The 1-minute load was 6.64 afterwards, under the limit of about 15, so the build started at 22:43:50 local in one attempt. EAS logged "Incremented buildNumber from 70 to 71". The build took about 8 minutes.

Purpose: put the photo, entry and overview batches on Leon's and Kami's phones: #1034 (D1, Photo and Note editor modes), #1037 (D6, one search on Tracker), #1032 (D4, the Birth record feeds Shots and Growth), #1035 (Polaroid stack on Today and a full-screen viewer), #1038 (iPhone-style album), #1040 (D2, Add shows Photo and Note and the old tiles are retired) and #1042 (D7, baby overview page).
Build source commit: `58b3487107cee3aedbbeb7044eda7055e0471f89` (`origin/main`, the merge of #1042). It also includes #1033, the build 70 record (docs only).
Previous family build: `1.2.0 (70)`, built from `ab70fe6d0`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (70)`, `VALID`. This upload is `1.2.0 (71)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (71) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 70) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (71) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (71) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 70. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key.
- Proof this build carries each batch. Every string below was added by that batch's merge: it is absent from `baby-mobile` (tests and Markdown excluded) both at `ab70fe6d0` (build 70) and at the merge's first parent, and it was found once in `main.jsbundle`. The string with a curly apostrophe is stored as UTF-16LE; the rest are UTF-8.
  - D1 (#1034): "Worried about this" (`app/edit.tsx`); "What was the first?" and "Firsts start once your baby is here" (`lib/entry-shape.ts`).
  - D6 (#1037): "Search everything" (`app/(tabs)/tracker/index.tsx`, `app/search.tsx`); "Notes, questions, visits, logs, firsts and shots." and "Find a note, a doctor question, a visit, a log, a first or a shot." (`app/search.tsx`).
  - #1035: "Previous photo", "Opens it full screen" and "Your photos, loading" (`components/today-photos.tsx`).
  - #1038: "Remove this photo?", "Tap photos to choose them" and "Too late to undo: it was already sent." (`app/photos.tsx`).
  - D4 (#1032): "Goes in Shots when you save", "Comes off Shots when you save" and "Add the day you went home to put this on the Growth chart" (`app/birth-record.tsx`).
  - D2 (#1040): "Pick photos, add a line if you like" and "A thought, a memory, or something you’re worried about" (`app/add.tsx`, UTF-16LE).
  - D7 (#1042): "No visit booked" and "Nothing measured yet" (`components/baby-overview.tsx`); "Photos, visits, growth, shots and firsts" (`app/(tabs)/tracker/index.tsx`, `components/tips.tsx`).
  - Build 70's "Load older logs" and "Hide the photo space on Today", build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `8764398e96e888e93ec0cbb1ffaf87c22386fb1ccaa966af616acc8f13b541b4`.

## API gate

- No API change since build 70 is needed: `git diff ab70fe6d0 58b348710 -- api` is empty. The gate was still checked before attaching.
- Service `srv-d4l28evgi27c73es0ag0` was read once before upload (12:44:47Z) and once after `VALID` (12:58:54Z). Both times it was live on the #1027 merge `ab70fe6d0` (`dep-dcciku4s728c73e9qsdg`, finished 10:18:17Z), which includes `ab70fe6d0`, and `/health` returned 200. #1036 had not deployed. The Render key was read from `~/.render/cli.yaml` and never printed.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` from 12:52:06Z, finishing at 12:54:41Z on Dec 9 with no server errors. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `175db510-be19-4894-a39a-975c38fccc36`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 12:58:46Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 71, 70, 69 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Add.
Add → Keep now starts with Photo and Note. Journal, Moment, Journal photo, Health concern and Custom are gone from Add. Photo opens your library first; tap First to make it a milestone. Note has a "Worried about this" switch.

Photos on Today.
Today shows your photos as a small Polaroid stack that changes every few seconds. Tap it to see them full screen and swipe.

Photos & papers.
It's now an album like iPhone Photos. Tap a photo to enlarge it and swipe. Use Select to put several on Today or remove them. Remove asks first and has Undo.

Search.
Tracker has a search button. It searches notes, questions, visits, care logs, firsts and shots.

Baby page.
A baby's page is now an overview: latest photo, next visit, last growth, shots, firsts and the Birth record. Edit details is at the top.

Birth record.
Ticking Hep B adds it to Shots. The going-home weight goes on the Growth chart once you add the day you went home.

Please try:
Add a photo from Today, then put it on Today. And try Add → Note.
```

## Not done

No test, typecheck or simulator run was done for this release; each batch was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 70 to 71.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b71-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `upload-finished.txt`, `ship.log`, `render-check.log`, `strings.log`, `strings.py`, `render.py`, `asc-lib.mjs`, `upload.mjs`, `ship.mjs`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
