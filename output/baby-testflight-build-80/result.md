# Håfa Baby family build 1.2.0 (80) TestFlight record

**Build number: 80, as expected.** `npm ci` ran first. The 1-minute load was 75.05 at the start (17:07:17 local, Dec 12) and peaked at 112.92 during the wait, so the build waited for it to fall under about 30. It reached 21.59 at 17:10:54 local and the build started then, in one attempt. EAS logged "Incremented buildNumber from 79 to 80". The build took about 10 minutes.

Purpose: put #1088 on Leon's and Kami's phones. #1088 lets a parent mark a Water broke as a false alarm, keeping it for the doctor instead of deleting it:

- **The mark.** The Water broke sheet has an "It was a false alarm" choice under amount, color and odor. One tap marks it and another takes it back. Only its tick changes, so nothing under it moves.
- **The call line.** Once marked, from 37 weeks and with no pink, green or brown and no strong smell, the line is "Marked as a false alarm" and "If anything changes or you aren’t sure, call your care team." Before 37 weeks (or with no week known), or with a warning color or smell, it keeps the call-now line.
- **Where it shows.** "False alarm" leads the details on the Birth day row, the birth timeline and Today's Birth day line, for example "False alarm · Gush, clear or pale".
- **The contraction timer.** A false alarm is never taken for the real one, so the Water broke row stays ready for a real one. The latest false alarm from the last two days gets its own quiet row under it, "False alarm · <time>" with "Tap to change", which reopens it. That row only appears or goes once the sheet is closed. A real one logged after a false alarm leads the Water broke row, and the false alarm row stays under it.
- **The call sheet.** With no real one from the last two days, Copy and Share say "Possible water break (false alarm): <time>, <details>". A real one is always given instead.
- **Conflict review.** Sync & recovery shows "Marked false alarm" for a marked entry.

Build source commit: `22e799dd715ba32483f4d3e160536a4c774e4106` (`origin/main`, the merge of #1088). Since build 79's `85c93f3fe`, it also includes #1086 (the build 79 record, docs only) and #1087 (the API's top-level `false_alarm` on water steps, merged as `76d8884`). `origin/main` was still `22e799dd7` at the start and right before upload.
Previous family build: `1.2.0 (79)`, built from `85c93f3fe`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `79`, `78` and `77`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (80)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 79), run from a clean detached worktree at the commit above. It succeeded on the first attempt (17:10:54 to 17:20:46 local). Baby has no over-the-air updates, so this is a full native build. EAS production environment variables were read, not changed.
- The load wait and build ran as one background process (`wait-and-build.sh`), the same script as build 79 with this build's evidence folder. It was claimed with `dev-lifecycle` and released after it exited.

## IPA verification (`build-*.ipa`, deleted after upload)

IPA SHA-256: `5a0d9a6709fb79c0117a2fa0af32e8c4eccdfac7fc4e3b395dab004997942b1d`.

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (80) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (80) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (80) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) matches build 79's line for line, apart from the build number and the `main.jsbundle` hash (checked with `diff`).
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 79, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- `Frameworks/ExpoImageManipulator.framework` (added in build 75) is still in the app, signed with the same distribution identity and team.
- The gesture handler is still linked, as in build 79. The main binary `HfaBaby` contains `RNGestureHandlerModule` 7 times and `RNGestureHandlerButton` 57 times, and `main.jsbundle` names `RNGestureHandlerModule` once. #1088 added no native module.
- **Proof this build carries #1088 (`22e799dd7`).** Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `85c93f3fe` (build 79) and at the merge's first parent (`76d8884`), present at `22e799dd7`, and found in `main.jsbundle`:
  - "It was a false alarm" (the sheet's choice, `components/birth-day.tsx`): once, as UTF-8.
  - "Marked as a false alarm" (the calm call line's heading, `lib/medical-wording.ts`): once, as UTF-8.
  - "Possible water break (false alarm)" (the call sheet's line, `lib/contractions.ts`): once, as UTF-8.
  - "Marked false alarm" (the conflict review, `lib/saved-details.ts`): once, as UTF-8.
  - "False alarm · " (the contraction timer's row, the start of `False alarm · ${time}`): once, as UTF-16LE (the middle dot makes Hermes store it that way).
  - "If anything changes or you aren’t sure, call " (the calm call line, the start of its template): once, as UTF-16LE (the curly apostrophe).
- Earlier builds' strings are still present: build 79's "Green or brown", "Strong or bad", "Pink or bloody", "Saved. Delete takes it back.", "nothing chosen yet", "Tap to add details", "Tell them when it happened, how much, the color and any smell, and follow their instructions." and "Before 37 weeks, don’t wait. Call right away or go to the hospital. ", and "Water broke". Build 79's "Water broke: " prefix is now built from "Water broke" or "Possible water break (false alarm)" and then ": ", so it's no longer one literal, and "Water broke" is checked in its place. Also still present: build 78's "Take off Today", "Show all on Today" and "Remove…", build 77's "Tap or slide across photos to choose them", "A Photos row, until you choose some", "moved to Recently Deleted", "Restore photo", "Delete now?", "Recently Deleted needs a connection to load.", "Just me photos can’t go on Today. Share the moment with the family first", "Only a parent chooses Today’s photos." and "Only a parent can change Today’s photos.", build 76's "Delete the empty moment too", ": no words and no other photos." and "Delete this event and its ", build 75's "Open this photo", "Opens it full screen" and "Uploading ", build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital".
- `main.jsbundle` SHA-256: `900262731d08a05c9a676ea092fd9c8f04dd862d4037d203fd7fa095317423a0`.

## API gate

- The app writes a top-level `data.false_alarm` on a water step, and production rejected that key before #1087 (`JournalData` refuses extra keys). So the upload waited for #1087's API to be live.
- #1087 changes only `api/app/domains/baby/schemas.py` and `router.py` (`false_alarm` beside `water`, allowed only on a water step and in a journal PATCH) plus its tests. It has no migration. It sits beside `water` and not inside it, because build 79 sends the whole `water` on every choice and would wipe a key inside it. `api/` has no changes between `76d8884` and `22e799dd7` (an empty `git diff`).
- At the start (07:07Z on Dec 12), service `srv-d4l28evgi27c73es0ag0` was still live on `84715f4f48`, and main's CI on `76d8884` was still running (4 API shards). Its auto-deploy waits for checks (`checksPass`, path filter `api/**`). The build went ahead while the upload waited. CI finished at 07:12:33Z, and Render deployed `76d8884` by itself (`dep-dcef7ptg1s2s738nmpq0`, trigger `new_commit`, created 07:12:39Z, live at 07:14:29Z). Nothing was redeployed by hand.
- Before upload (07:21:16Z) and after `VALID`, right before attaching (07:28:53Z), that deploy was live on `76d8884144`. `/up` and `/health` returned 200, and an unauthenticated `GET /api/v1/baby/bootstrap` returned 401. An unauthenticated bootstrap also returned 401 at the start. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.
- This release didn't connect to the production database.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 07:25:00Z on Dec 12 with no server errors (36,890,231 bytes in 41.5 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 79. It was held in memory and written to a `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `cf1f0b3c-607c-47e0-9878-3fe34872c0e6`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 07:28:46Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 80, 79, 78 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Mark a water break as a false alarm.
Open a Water broke entry. Under the amount, color and odor, tick "It was a false alarm". It's kept for the doctor instead of deleted, and the row and timeline say "False alarm". After 37 weeks, with no pink, green or brown and no strong smell, the call line turns calm: "Marked as a false alarm. If anything changes or you aren't sure, call your care team." Before 37 weeks, or with a warning color or smell, it still says to call now. Tap it again to take the mark back.

On the contraction timer.
Once the sheet closes, a false alarm gets its own "False alarm" row under Water broke, which opens it again. The Water broke row is ready for a real one. If there's no real one, the hospital call sheet's Copy and Share say "Possible water break (false alarm):" with the time and details.

Please try:
- Mark a test Water broke as a false alarm, close the sheet, and check the rows. Then unmark it.
- Mark it with a pink color, then before 37 weeks, and check the call line still says now.
- After a false alarm, tap Water broke for a real one and check it leads.
- Copy the call sheet with only a false alarm, then with a real one.
- Check the mark on the other parent's phone.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md). They are build 79's 56 steps, unchanged, then 7 new steps:

- 57: marking a Water broke as a false alarm and unmarking it, with the calm call line and the rows on Birth day and the timeline.
- 58: the call line staying call-now with the mark when the color is pink, green or brown, the smell is strong, or it's before 37 weeks.
- 59: the contraction timer's "False alarm · <time>" row appearing only after the sheet closes, reopening the entry, and going when unmarked.
- 60: a real water break logged after a false alarm leading the Water broke row, with the false alarm kept under it.
- 61: the call sheet's Copy and Share saying "Possible water break (false alarm): …" with no real one, and "Water broke: …" once there is one.
- 62: the other parent's phone, including a phone still on build 79 changing a choice without losing the mark.
- 63: a caregiver sees none of it.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. The false alarm changes still need a look on a phone (steps 57 to 63).
- No test or typecheck was run for this release; #1087 and #1088 were gated through their own CI. The checks above are static (signing, entitlements, linked frameworks and binary contents). The changes weren't tried on a device from this build, and no write of `data.false_alarm` was made against production from this release.
- This release made no API deploy (Render deployed #1087 on its own), no migration and no production database reads or writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 79 to 80.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b80-2026-12-12/` (`eas-build.log`, `npm-ci.log`, `wait-and-build.sh`, `wait-and-build.out`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`, `worktree.txt`). The IPA, its extracted copy and this build's Xcode archive (`HfaBaby 2026-12-12 17.13.03.xcarchive`, build 80) were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. The load-wait and build process was claimed with `dev-lifecycle` and released after it exited. No `eas`, `xcodebuild` or `altool` process is left running.
