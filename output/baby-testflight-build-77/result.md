# Håfa Baby family build 1.2.0 (77) TestFlight record

**Build number: 77, as expected.** `npm ci` ran first. The 1-minute load was 96.14 at the start and 58.65 when the build was ready, so the build waited for it to fall under about 30. It reached 27.48 at 19:26:22 local (Dec 11), and the build started then, in one attempt. EAS logged "Incremented buildNumber from 76 to 77". The build took about 11 minutes.

Purpose: put four changes on Leon's and Kami's phones.

- **#1079 and #1080, shared Today photos.** Today's photos are one list per baby, shared between the parents. Either parent can add or remove one. A photo from a Just me moment can't go on it ("Just me photos can’t go on Today. Share the moment with the family first."). Caregivers get no Today controls.
- **#1074 and #1075, Recently Deleted.** Deleted moments, notes and photos are kept for 30 days, with Restore and Delete now. Toasts say "moved to Recently Deleted". It's reached from Photos & papers and from Settings.
- **#1077, slide to select.** In the album's Select mode, sliding a finger sideways across photos picks every photo it passes. The app now has a root `GestureHandlerRootView`.
- **#1076, the slim Photos row.** With no photos chosen, Today shows a compact Photos row instead of the big empty photo box. The layout holds while Today is on screen.

Build source commit: `b1aea896ec6c5bb96f4990feafb9674df44e964e` (`origin/main`, the merge of #1080). Since build 76's `9dcb7fec4` it also includes #1078 (the build 76 record, docs only). `origin/main` was still `b1aea896e` right before upload.
Previous family build: `1.2.0 (76)`, built from `9dcb7fec4`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `76`, `75` and `74`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (77)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 76), run from a clean detached worktree at the commit above. It succeeded on the first attempt (19:26:22 to 19:36:59 local). Baby has no over-the-air updates, so this is a full native build. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (77) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (77) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (77) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) matches build 76's line for line, apart from the build number and the `main.jsbundle` hash (checked with `diff`).
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 76, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- `Frameworks/ExpoImageManipulator.framework` (added in build 75) is still in the app, signed with the same distribution identity and team.
- **Gesture handler is linked.** `react-native-gesture-handler` (~2.32.0) was already in `baby-mobile/package.json` at `9dcb7fec4`. #1077 added no native module; it wraps the app in a root `GestureHandlerRootView`. The main binary `HfaBaby` contains the native module (`RNGestureHandlerModule` 7 times, `RNGestureHandlerButton` 57 times). It's statically linked, so there's no separate framework. `main.jsbundle` names `RNGestureHandlerModule` once.
- Proof this build carries #1076, #1077, #1075 and #1080. Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `9dcb7fec4` (build 76) and at its own merge's first parent, present at `b1aea896e`, and found in `main.jsbundle`. Strings with a curly apostrophe are stored as UTF-16LE.
  - #1076 (`6ab38e5bc`): "A Photos row, until you choose some" (`app/what-shows.tsx`, the Buttons & cards switch for the new row), once as UTF-8. The row's own line "3 photos · Choose some for Today" is a template (`${photos} photos · Choose ${"it" or "some"} for Today`), so it isn't in the source or the bundle whole. Its pieces (" · Choose ", " for Today") were already in the source at `9dcb7fec4`, so they don't prove the change.
  - #1077 (`68205aff0`): "Tap or slide across photos to choose them" (`app/photos.tsx`), once as UTF-8.
  - #1075 (`a45021a84`): "Recently Deleted" (3 times as UTF-8), "moved to Recently Deleted", "Restore photo", "Delete now?" and "Recently Deleted needs a connection to load." (once each, UTF-8).
  - #1080 (`b1aea896e`): "Just me photos can’t go on Today. Share the moment with the family first" (`lib/api.ts`), "Only a parent chooses Today’s photos." (`app/today-photos.tsx`) and "Only a parent can change Today’s photos." (`lib/today-photos.ts`), once each as UTF-16LE.
- Earlier builds' strings are still present: build 76's "Delete the empty moment too", ": no words and no other photos." and "Delete this event and its ", build 75's "Open this photo", "Opens it full screen" and "Uploading ", build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital".
- `main.jsbundle` SHA-256: `614797dc62c5e8f065f3999fc7779bf0065d86fd1970177e6ec430ae32298b75`.

## API gate

- This build needs #1079's shared Today API (migration 073) and #1074's Recently Deleted API (migration 072). Without them the app falls back to the old behavior: its own Today list in the profile, and no Recently Deleted rows.
- Service `srv-d4l28evgi27c73es0ag0` was read at the start (09:24:34Z on Dec 11), before upload (09:37:42Z) and after `VALID`, right before attaching (09:45:46Z). Each time it was live on `414589c4fa` (`dep-dcds037lot8c73c1allg`, live since 09:21:02Z), the merge of #1079, and `/health` returned 200. `api/` has no changes between `414589c4f` and `b1aea896e`. The Render key was read from `~/.render/cli.yaml` and never printed.
- Migrations 072 (`072_add_baby_recently_deleted.py`) and 073 (`073_add_baby_today_photos.py`) are in the deployed source. The lead confirmed they're applied in production (`schema_migrations` max = 73). This release didn't connect to the production database.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 09:41:16Z on Dec 11 with no server errors (36,880,224 bytes in 33.6 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 76. It was held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `9db68b35-11bc-40fa-bc61-db86816dc4db`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 09:45:35Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 77, 76, 75 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Today's photos are now shared.
The photos on Today are one list for the baby, shared between you and Kami. If one of you adds or removes a photo, the other sees the same Today. Only photos from moments shared with the family can go on it, so a "Just me" photo is turned away with a short note.

Recently Deleted.
Deleted moments and photos now wait in Recently Deleted for 30 days. You can put them back with Restore, or erase them for good with Delete now. Find it at the bottom of Photos & papers, or in Settings.

Slide to select.
In the album, tap Select, then slide your finger sideways across photos to pick several at once. Keep sliding down to pick whole rows.

A slim Photos row.
When no photos are chosen for Today, Today shows a small Photos row instead of the big photo. Tap it to open the album.

Please try:
- Add a photo to Today on one phone and check it shows on the other.
- Delete a test moment, find it in Recently Deleted and restore it.
- In the album, tap Select and slide across a few photos.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md): build 76's 21 steps, with steps 16 and 17 updated for Recently Deleted, then 18 new steps:

- 22 to 25: shared Today. Leon adds and Kami sees it, Kami removes and it's gone for Leon, a Just me photo is refused with its message, and a caregiver has no Today controls.
- 26 to 29: Recently Deleted. Delete a test moment, find it from Photos & papers and from Settings, restore it with its photos, and use Delete now on another.
- 30 to 36: slide to select on a real phone. Starting near a tile edge, sideways vs up-and-down swipes and a thumb arc, dragging down 3 or more rows, edge auto-scroll under the large title and at the bottom, the left-edge back-swipe in Select, tap and long-press outside Select, and other screens' sheets, the Today pager and the keyboard.
- 37 to 39: the slim Photos row. It opens the album, the count waits for the album to load, and choosing photos brings the big photo back.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. All four changes still need a look on a phone (steps 16, 17 and 22 to 39). Slide to select in particular has had no device or simulator run at all; #1077 was tested with unit tests only.
- No test or typecheck was run for this release; each PR was gated through its own CI. The checks above are static (signing, entitlements, linked frameworks and binary contents). The changes weren't tried on a device from this build.
- This release made no API deploy, no migration and no production database reads or writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 76 to 77.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b77-2026-12-11/` (`eas-build.log`, `npm-ci.log`, `wait-and-build.sh`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and this build's Xcode archive (`HfaBaby 2026-12-11 19.28.48.xcarchive`, build 77) were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. The load-wait and build process was claimed with `dev-lifecycle` and released after it exited. No `eas`, `xcodebuild` or `altool` process is left running.
