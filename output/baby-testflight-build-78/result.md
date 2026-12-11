# Håfa Baby family build 1.2.0 (78) TestFlight record

**Build number: 78, as expected.** `npm ci` ran first. The 1-minute load was 172.14 at the start (20:50:11 local, Dec 11) and peaked at 249.39, so the build waited for it to fall under about 30. It reached 28.39 at 21:49:08 local and the build started then, in one attempt. EAS logged "Incremented buildNumber from 77 to 78". The build took about 10 minutes.

Purpose: put #1082 on Leon's and Kami's phones.

- **Select buttons that match the selection.** In the album's Select mode, the left button follows what's picked. If none of the picked photos are on Today, it reads "Show on Today". If all are, it reads "Take off Today". If it's a mix, it reads "Show all on Today", which adds only the ones not yet on Today. For a parent, the second button is now "Remove…", which opens a menu with "Take off Today (N)" (only when some picked photos are on Today) and "Remove N photos". A caregiver keeps a plain "Remove" button and has no Today button.
- **Gentle auto-turn on Today's photo.** With 2 or more photos on Today, the big photo turns to the next every 8 seconds while Today is on screen and the app is active. Any touch on it (tap, swipe or long press) stops the turning for the rest of that visit. Leaving Today, sending the app to the background or switching babies starts a new visit. It doesn't turn while a photo is uploading, open full screen or in its peek, or with Reduce Motion or a screen reader on.

Build source commit: `28860fb8e25ab2dbee1de6636028ec2506515566` (`origin/main`, the merge of #1082). Since build 77's `b1aea896e`, it also includes #1081 (the build 77 record, docs only). `origin/main` was still `28860fb8e` right before upload.
Previous family build: `1.2.0 (77)`, built from `b1aea896e`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `77`, `76` and `75`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (78)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 77), run from a clean detached worktree at the commit above. It succeeded on the first attempt (21:49:08 to 21:58:41 local). Baby has no over-the-air updates, so this is a full native build. EAS production environment variables were read, not changed.
- The load wait and build ran as one background process (`wait-and-build.sh`), the same script as build 77 with this build's evidence folder. It was claimed with `dev-lifecycle` and released after it exited.

## IPA verification (`build-*.ipa`, deleted after upload)

IPA SHA-256: `d3b03b75eb0125da1c131e0613e24936aea8b5e52214477874c76e56ac46c0c6`.

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (78) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (78) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (78) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) matches build 77's line for line, apart from the build number and the `main.jsbundle` hash (checked with `diff`).
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 77, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- `Frameworks/ExpoImageManipulator.framework` (added in build 75) is still in the app, signed with the same distribution identity and team.
- The gesture handler is still linked, as in build 77. The main binary `HfaBaby` contains `RNGestureHandlerModule` 7 times and `RNGestureHandlerButton` 57 times, and `main.jsbundle` names `RNGestureHandlerModule` once. #1082 added no native module.
- **Proof this build carries #1082 (`28860fb8e`).** Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `b1aea896e` (build 77) and at the merge's first parent, present at `28860fb8e` (`app/photos.tsx`), and found in `main.jsbundle`:
  - "Take off Today": once, as UTF-8.
  - "Show all on Today": once, as UTF-8.
  - "Remove…": once, as UTF-16LE (the ellipsis character makes Hermes store it that way).
  - "Take off Today (": once, as UTF-8. It's the start of the template `Take off Today (${n})` in the Remove… menu.
  - The auto-turn (`components/today-photos.tsx`) adds no words a person sees, so no string proves it. It merged in the same commit as the strings above, so it's in this bundle.
- Earlier builds' strings are still present: build 77's "Tap or slide across photos to choose them", "A Photos row, until you choose some", "moved to Recently Deleted", "Restore photo", "Delete now?", "Recently Deleted needs a connection to load.", "Just me photos can’t go on Today. Share the moment with the family first", "Only a parent chooses Today’s photos." and "Only a parent can change Today’s photos.", build 76's "Delete the empty moment too", ": no words and no other photos." and "Delete this event and its ", build 75's "Open this photo", "Opens it full screen" and "Uploading ", build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital".
- `main.jsbundle` SHA-256: `1456b2727aed430840deae7b3d7b05246a72593bcc448bfdd8f702b1628d12c2`.

## API gate

- #1082 is app-only. It uses the shared Today API from #1079 (migration 073) and Recently Deleted from #1074 (migration 072), both already live for build 77.
- `api/` has no changes between `414589c4f` and `28860fb8e` (an empty `git diff`).
- Service `srv-d4l28evgi27c73es0ag0` was read at the start (10:50Z on Dec 11), before upload (11:59Z) and after `VALID`, right before attaching (12:07:01Z). Each time it was live on `414589c4fa` (`dep-dcds037lot8c73c1allg`, live since 09:21:02Z), the merge of #1079, and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.
- This release didn't connect to the production database.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 12:04:02Z on Dec 11 with no server errors (36,882,839 bytes in 42.8 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 77. It was held in memory and written to a `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `9b4a02ea-79ac-487c-b4ca-2737cc8e81a6`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 12:06:51Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 78, 77, 76 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Select buttons that match what you picked.
In the album, tap Select and pick some photos. The left button now says what it will do. If none of them are on Today, it says "Show on Today". If all of them are, it says "Take off Today". If it's a mix, it says "Show all on Today". "Remove…" opens a short menu with your counts, for example "Take off Today (2)" and "Remove 3 photos". The first takes the picked photos off Today and keeps them in the album. The second takes them off their moments.

Today's photo turns gently by itself.
When there are 2 or more photos on Today, the big photo moves to the next one every 8 seconds. As soon as you touch it, it stops for the rest of that visit. Leave Today and come back and it starts again. It stays still if Reduce Motion or VoiceOver is on.

Please try:
- In the album, tap Select and pick photos that are on Today, then ones that aren't, then a mix. Check the button's words each time.
- Tap Remove… and look at the menu. Tap outside it to close it.
- Open Today and watch the photo turn. Swipe it once and check it stops turning.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md). They are build 77's 39 steps, with step 14 updated (the Today photo now turns by itself until touched) and step 25 updated (a caregiver's Select buttons), then 9 new steps:

- 40 to 42: the three Select button states. "Show on Today" when none are on Today, "Take off Today" when all are (and taking them off), and "Show all on Today" for a mix (it adds only the missing ones, and respects Today's 12-photo limit). The words change as the selection changes.
- 43: the Remove… menu. Its counts, closing it without acting, Take off Today (N), the menu without that line when none are on Today, Remove N photos going to Recently Deleted with Undo, and both buttons disabled with nothing picked.
- 44: auto-turn happens about every 8 seconds and wraps to the first photo. It holds still during uploads, full screen and the peek.
- 45: a swipe, a tap or a long press stops it for the visit.
- 46: it resumes after leaving Today and returning, after the app comes back from the background, and on switching babies.
- 47 and 48: it stays off with Reduce Motion and with VoiceOver.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. Both changes still need a look on a phone (steps 14, 25 and 40 to 48).
- No test or typecheck was run for this release; #1082 was gated through its own CI. The checks above are static (signing, entitlements, linked frameworks and binary contents). The changes weren't tried on a device from this build.
- This release made no API deploy, no migration and no production database reads or writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 77 to 78.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b78-2026-12-11/` (`eas-build.log`, `npm-ci.log`, `wait-and-build.sh`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`, `worktree.txt`). The IPA, its extracted copy and this build's Xcode archive (`HfaBaby 2026-12-11 21.51.22.xcarchive`, build 78) were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. The load-wait and build process was claimed with `dev-lifecycle` and released after it exited. No `eas`, `xcodebuild` or `altool` process is left running.
