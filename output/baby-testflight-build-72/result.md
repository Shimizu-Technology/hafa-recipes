# Håfa Baby family build 1.2.0 (72) TestFlight record

**Build number: 72, as expected.** `npm ci` ran first. The 1-minute load was 9.58 at the start, under the limit of about 15, so the build started at 09:17:02 local in one attempt. EAS logged "Incremented buildNumber from 71 to 72". The build took about 7 minutes.

Purpose: put the visit and album batches on Leon's and Kami's phones: #1044 (D3a, one visit page with four buttons and Next steps), #1045 (D3b, Kami's own visits, Add → Visit, questions by person) and #1046 (Today's photo card opens the album, Choose for Today, long-press preview).
Build source commit: `b43d6ae57ff5ffc42289eed12137e7c3441eb266` (`origin/main`, the merge of #1046). It also includes #1036 (D0, API only, already deployed) and #1043, the build 71 record (docs only).
Previous family build: `1.2.0 (71)`, built from `58b348710`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `71`, `70` and `69`, all `VALID`. This upload is `1.2.0 (72)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.
- The shell's default Node was 22.12.0, below `baby-mobile`'s `>=22.13.0`, so both `npm ci` and the build used nvm's 22.14.0, the same version as build 71.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (72) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 71) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (72) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (72) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. These match build 71. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. A plain text search also matches `pk_live_` twice more and `pk_test_` twice. Those four are bare prefixes with nothing after them, in two places in the bundle, so they are not keys.
- Proof this build carries each batch. Every string below was added by that batch's merge. It is absent from `baby-mobile` (tests and Markdown excluded) both at `58b348710` (build 71) and at the merge's first parent, and it was found once in `main.jsbundle`. The two strings with a curly apostrophe are stored as UTF-16LE; the rest are UTF-8.
  - D3a (#1044): "Photo of a paper" (`components/visit-actions.tsx`, `visit-papers.tsx`, `visit-shots.tsx`); "Next steps" (`components/visit-sections.tsx`, `app/event/[id].tsx`); "Which shot?" (`components/visit-shots.tsx`); "A summary, handout or the vaccine card. It goes with this visit." (`components/visit-actions.tsx`); "This can’t be added to this visit from here. Nothing has changed." (`app/visit/[part].tsx`, UTF-16LE).
  - D3b (#1045): "A doctor’s visit, for you or your baby" (`app/add.tsx`, UTF-16LE); "Which visit is it for?" and "Appointment unavailable. Your numbers stay in Tracker." (`components/visit-sections.tsx`); "Which number" and "Your numbers can be added from the day of the visit. Nothing has changed." (`components/visit-numbers.tsx`).
  - #1046: "Choose for Today", "Tick a few to show under the date" and "Still working on the last one. Try again in a moment." (`app/photos.tsx`); "See all photos" (`app/add.tsx`); "Open album" (`app/edit.tsx`, `components/ui.tsx`); "Opens your album" (`components/today-photos.tsx`).
  - Build 71's "Search everything", "No visit booked" and "Remove this photo?", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `4bfa975b1d7ec88c9d7f9d22ea0c351d8cc0b7fd366f1cd9b8332511d61df5f0`.

## API gate

- No API change since D0 (#1036, `c86367f78`): `git diff c86367f78 b43d6ae57 -- api` is empty.
- Service `srv-d4l28evgi27c73es0ag0` was read three times: at the start (about 23:16Z on Dec 9), before upload (23:25:12Z) and after `VALID`, right before attaching (23:35:02Z). Each time it was live on the #1036 merge `c86367f786` (`dep-dccliuek1f9s73al6uvg`, finished 13:38:45Z on Dec 9), and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` from 23:26:00Z to 23:30:19Z on Dec 9 with no server errors. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`). It was read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `588cded3-2e9d-43f6-9163-0d960d962aa9`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- EAS's `appStoreConnectApiKey.byId` lookup returned "Unexpected server error" on every try (the session itself was fine). The same key, by the same id `a1ec0569-…`, was read from the account's key list instead. Only the lookup changed; it is the same key build 71 used.
- Processing state: **`VALID`** (by 23:34:53Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 72, 71, 70 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Doctor visits.
A visit now has one page with four buttons: Numbers, What they said, Photo of a paper and Shots. Each opens its own sheet. Next steps on the visit lists its follow-ups.

Your own visits.
Kami, your own visits have a Numbers button for your weight and blood pressure. Only you can see them.

Add → Visit.
Add has a Visit tile. "Who is it for?" lets you pick Me, a baby, or the other parent. Questions for the doctor now belong to one person.

Results, Follow up and Note.
These are gone from the visit form. Anything you wrote there before still shows, but you can't edit it.

Photos on Today.
Tap the photo card on Today (it says "Photos ›") to open the album. With no photos chosen, it says how many photos you have and asks you to choose some for Today.

Album.
Use Choose for Today in the album to pick what Today shows. Press and hold a photo for a preview with Show on Today or Remove from Today, Share and Remove photo. Add has "See all photos". After you save a photo, the message has Undo and Open album.

Please try:
Open a visit and use each of the four buttons. Then tap the photo card on Today and press and hold a photo.
```

## Not done

No test, typecheck or simulator run was done for this release; each batch was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 71 to 72.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b72-2026-12-10/` (`eas-build.log`, `npm-ci.log`, `load-at-start.log`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
