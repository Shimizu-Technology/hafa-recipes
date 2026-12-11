# Håfa Baby family build 1.2.0 (75) TestFlight record

**Build number: 75, as expected.** `npm ci` ran first. The 1-minute load was 147.74 when the build was ready, so the build waited for it to fall under about 30. It reached 25.59 at 11:48:12 local (Dec 11), and the build started at 11:48:22 with a load of 23.67, in one attempt. EAS logged "Incremented buildNumber from 74 to 75". The build took about 13 minutes. Other sessions pushed the load back to about 134 partway through, which slowed the build but did not break it.

Purpose: put three changes on Leon's and Kami's phones: #1068 (Today's photos as one big photo you swipe), #1069 (removing an album photo asks "Remove photo only" or "Delete moment too", with Undo) and #1070 (faster multi-photo uploads, resized on the phone to 2000 px and sent two at a time, with "Uploading 3 of 8" on Today).
Build source commit: `f71847e0d40bcd392eec4cc088d162cd4d74e120` (`origin/main`, the merge of #1070). It also includes #1065 (the build 74 record, docs only) and #1066/#1067 (Recipes and Workouts only, nothing in `baby-mobile`).
Previous family build: `1.2.0 (74)`, built from `98cf9b42f`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `74`, `73` and `72`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (75)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages, now including `expo-image-manipulator` 57.0.23), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 74), run from a clean detached worktree at the commit above. It succeeded on the first attempt (11:48:22 to 12:01:42 local). #1070 added a native module, so this had to be a full native build; Baby has no over-the-air updates. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (75) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (75) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (75) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) is the same as build 74's, line for line, apart from the build number and the `main.jsbundle` hash.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 74, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- New native module: `Frameworks/ExpoImageManipulator.framework` is in the app, signed with the same distribution identity and team. The main binary links `@rpath/ExpoImageManipulator.framework/ExpoImageManipulator` and imports `ImageManipulatorModule`'s type metadata and its `AnyModule` conformance, which is how Expo's module provider registers it. The framework holds `ExpoImageManipulator.ImageManipulatorModule`.
- Proof this build carries each change. Every string below was added by that PR's merge. It is absent from `baby-mobile` (tests and Markdown excluded) both at `98cf9b42f` (build 74) and at the merge's first parent, and it was found in `main.jsbundle`. Strings with a curly apostrophe are stored as UTF-16LE; the rest are UTF-8.
  - #1068 (`998fb51d5`): the VoiceOver action "Open photo", the hint "Opens it full screen", and "Open this photo" (`components/today-photos.tsx`). The caption line itself shows each moment's own title, and "Photos ›" and "Your photos" were already in build 74, so they don't prove the change.
  - #1069 (`3ab6393e4`): "Remove photo only", "Remove photos only", "Delete moment too: the whole moment is deleted." (`app/photos.tsx`), "Delete moment too" (`app/photos.tsx`, `lib/album.ts`), and "This moment couldn’t be deleted here. Open it to change it." (`app/photos.tsx`, UTF-16LE).
  - #1070 (`f71847e0d`): "Uploading " (`lib/today-photos.ts`), the start of the progress caption. The whole line, for example "Uploading 3 of 8", is built from the counts when the app runs, so it isn't stored whole in the bundle.
  - Build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `7790ed8d96a55ec98a32ca4eb47c6c65f08d8cfad580f2844027efa878352a8e`.

## API gate

- #1070 changed `api/` (`api/app/domains/baby/security.py`: two uploads in flight per person instead of one; the process cap stays at four). The upload waited for that change to be live.
- `main`'s checks for `f71847e0d` finished green at 03:02:11Z on Dec 11 (Baby mobile at 01:50:08Z, API at 03:02:11Z). Render auto-deployed it: `dep-dcdmfee0tbcc73d81qu0` went live on `f71847e0d4` at 03:04:08Z, about two minutes later. No deploy failed, and this release triggered none.
- Service `srv-d4l28evgi27c73es0ag0` was read at the start (01:41:09Z, still live on `0b2ccf02b9`), watched until the deploy went live, read before upload (03:04:18Z) and read again after `VALID`, right before attaching (03:12:28Z). At the last two it was live on `f71847e0d4`, which contains `f71847e`, and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 03:09:14Z on Dec 11 with no server errors (36,432,385 bytes in 43.6 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 74. It was held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `d1d974d4-f09b-422f-a044-d4e4623797b5`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 03:12:18Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 75, 74, 73 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
One big photo on Today.
Today's photos are now one big photo. Swipe sideways to see the others. The dots and the "2 of 5" in the corner show where you are, and the line underneath shows the moment, with "Photos ›" to open the album. Tap the photo to open it full screen. Press and hold it to peek, with Remove from Today, Share and Open entry.

Removing a photo, or the whole moment.
When you remove a photo in the album, it now asks: "Remove photo only" keeps the moment and its words, and "Delete moment too" deletes the whole entry. Both have Undo. Only parents see Delete moment too.

Faster photo uploads.
Saving several photos at once is much quicker now, and the photo on Today counts up while they go, for example "Uploading 3 of 8".

Please try:
- Swipe through Today's photo, tap it, then press and hold it.
- In Photos, remove one photo with "Remove photo only", then tap Undo. Try "Delete moment too" on a test moment, then Undo.
- Add 8 photos to one moment and watch "Uploading 1 of 8" count up on Today.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md): build 74's 13 steps, plus steps 14 to 21: swiping and tapping the Today photo, the long-press peek and Remove from Today, Remove photo only with Undo, Delete moment too with Undo, 8 photos with "Uploading N of 8" and how long it takes, a caregiver not seeing Delete moment too, turning the phone, and VoiceOver.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. The load was 26 for a few minutes after the build, then rose to about 205 by the time the build was shipped (13:13 local). #1068 and #1069 deferred their simulator checks to build 75 QA, so the Today pager and the album's remove question still need a look, on a phone (steps 14 to 21) or in a separate simulator QA run.
- No test or typecheck was run for this release; #1068, #1069 and #1070 were each gated through their own PR. The checks above are static (signing, entitlements, linked frameworks and binary contents). The changes were not tried on a device from this build.
- This release made no API deploy (Render deployed `f71847e0d` on its own after main's checks passed), no migration and no production data writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 74 to 75.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b75-2026-12-11/` (`eas-build.log`, `npm-ci.log`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `native-module.log`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `render-wait.log`, `render-wait.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and this build's Xcode archive were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process is left running.
