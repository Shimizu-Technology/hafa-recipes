# Håfa Baby family build 1.2.0 (79) TestFlight record

**Build number: 79, as expected.** `npm ci` ran first. The 1-minute load was 77.10 at the start (15:28:27 local, Dec 12) and 116.98 at the first wait check, so the build waited for it to fall under about 30. It reached 22.52 at 15:31:09 local and the build started then, in one attempt. EAS logged "Incremented buildNumber from 78 to 79". The build took about 9 minutes.

Purpose: put #1085 on Leon's and Kami's phones. #1085 logs how the water broke, as TACO (time, amount, color, odor):

- **Water broke on Birth day.** From 37 weeks, tapping Water broke logs the time and opens a sheet with "Saved. Delete takes it back." It asks Amount (Gush, Trickle, Not sure), Color (Clear or pale, Pink or bloody, Green or brown, Not sure) and Odor (None or mild, Strong or bad, Not sure), one tap each. Tapping a chosen one clears it, and each tap saves at once.
- **The call line.** Under the choices, "Call your care team right away", or "now" in red for pink, green or brown, a strong or bad smell, or before 37 weeks (or no week known). Before 37 weeks it adds "Before 37 weeks, don’t wait. Call right away or go to the hospital." Its room is kept for its longest wording, so nothing in the sheet moves when it changes. Links to Cleveland Clinic, MedlinePlus and ACOG sit under the buttons.
- **Where the details show.** On the Birth day rows, the birth timeline and Today's Birth day line. The contraction timer's hospital call sheet adds a "Water broke: <time>, <details>" line to Copy and Share when one was logged in the last two days.
- **Water broke on the contraction timer, at any week.** A row under the session's numbers, for parents only. One from the last two days shows its time and details and opens it again, so a second tap doesn't log a second one.
- **Conflict review.** Sync & recovery shows "Water: <details>" (or "Water: nothing chosen yet") for a water entry, so the other parent's choices aren't hidden.

Build source commit: `85c93f3fe8e0177c690db5a711a43178e470fb61` (`origin/main`, the merge of #1085). Since build 78's `28860fb8e`, it also includes #1083 (the build 78 record, docs only) and #1084 (the API's typed `water` field on birth-step journal records, merged as `84715f4`). `origin/main` was still `85c93f3fe` at the start and right before upload.
Previous family build: `1.2.0 (78)`, built from `28860fb8e`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `78`, `77` and `76`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (79)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 78), run from a clean detached worktree at the commit above. It succeeded on the first attempt (15:31:09 to 15:40:30 local). Baby has no over-the-air updates, so this is a full native build. EAS production environment variables were read, not changed.
- The load wait and build ran as one background process (`wait-and-build.sh`), the same script as build 78 with this build's evidence folder. It was claimed with `dev-lifecycle` and released after it exited.

## IPA verification (`build-*.ipa`, deleted after upload)

IPA SHA-256: `c911e88062fbb2dd05de008e202aeda60d300b8b373fb5314b11d68a909c3a55`.

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (79) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (79) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (79) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) matches build 78's line for line, apart from the build number and the `main.jsbundle` hash (checked with `diff`).
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 78, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- `Frameworks/ExpoImageManipulator.framework` (added in build 75) is still in the app, signed with the same distribution identity and team.
- The gesture handler is still linked, as in build 78. The main binary `HfaBaby` contains `RNGestureHandlerModule` 7 times and `RNGestureHandlerButton` 57 times, and `main.jsbundle` names `RNGestureHandlerModule` once. #1085 added no native module.
- **Proof this build carries #1085 (`85c93f3fe`).** Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `28860fb8e` (build 78) and at the merge's first parent (`84715f4`), present at `85c93f3fe`, and found in `main.jsbundle`:
  - "Green or brown", "Strong or bad" and "Pink or bloody" (the sheet's choice labels, `lib/water.ts`): once each, as UTF-8.
  - "Saved. Delete takes it back." (`components/birth-day.tsx`): once, as UTF-8.
  - "Water broke: " (`lib/contractions.ts`): once, as UTF-8. It's the start of the call sheet's `Water broke: ${…}` line.
  - "Water: " and "nothing chosen yet" (`lib/saved-details.ts`): once each, as UTF-8. Together they're the conflict review's `Water: ${waterWords(water) || "nothing chosen yet"}`, so "Water: nothing chosen yet" isn't one literal in the source or the bundle.
  - "Tap to add details" (the contraction timer's row, `components/birth-day.tsx`): once, as UTF-8.
  - "Tell them when it happened, how much, the color and any smell, and follow their instructions." (the call line, `lib/medical-wording.ts`): once, as UTF-8.
  - "Before 37 weeks, don’t wait. Call right away or go to the hospital. " (`lib/medical-wording.ts`): once, as UTF-16LE (the curly apostrophe makes Hermes store it that way).
- Earlier builds' strings are still present: build 78's "Take off Today", "Show all on Today" and "Remove…", build 77's "Tap or slide across photos to choose them", "A Photos row, until you choose some", "moved to Recently Deleted", "Restore photo", "Delete now?", "Recently Deleted needs a connection to load.", "Just me photos can’t go on Today. Share the moment with the family first", "Only a parent chooses Today’s photos." and "Only a parent can change Today’s photos.", build 76's "Delete the empty moment too", ": no words and no other photos." and "Delete this event and its ", build 75's "Open this photo", "Opens it full screen" and "Uploading ", build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital".
- `main.jsbundle` SHA-256: `565d932270dbd9507ebcbc7b1973d9661e8d6daba843df9fbe5746cc9e3600c4`.

## API gate

- The app writes `data.water` on a birth step, and production rejected that key before #1084 (`JournalData` refuses extra keys). So the upload waited for #1084's API to be live.
- #1084 changes only `api/app/domains/baby/schemas.py` and `router.py` (the typed `water` field, kept only on a birth step, and allowed in a journal PATCH) plus its tests. It has no migration. `api/` has no changes between `84715f4` and `85c93f3fe` (an empty `git diff`).
- At the start (05:28Z on Dec 12), service `srv-d4l28evgi27c73es0ag0` was still live on `414589c4fa`. Its auto-deploy is set to wait for checks (`checksPass`, path filter `api/**`), and main's CI on `84715f4` was still running. The build went ahead while the upload waited. Render then deployed `84715f4` by itself (`dep-dcedonlbedkc73bmvu9g`, trigger `new_commit`, created 05:32:14Z, live at 05:34:02Z). Nothing was redeployed by hand.
- Before upload (05:41:08Z) and after `VALID`, right before attaching (05:47:49Z), that deploy was live on `84715f4f48`. `/up` and `/health` returned 200, and an unauthenticated `GET /api/v1/baby/bootstrap` returned 401. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.
- This release didn't connect to the production database.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 05:44:25Z on Dec 12 with no server errors (36,889,077 bytes in 38.3 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 78. It was held in memory and written to a `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `58794aa4-b99c-475d-b5c1-a9b3e9f2d571`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 05:47:40Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 79, 78, 77 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Log how the water broke.
On Birth day (from 37 weeks), tap Water broke. It keeps the time now and opens a sheet that says "Saved. Delete takes it back." Pick the amount, color and odor, one tap each. Tap a choice again to clear it. Under the choices, a line says when to call the care team. It says "now" for pink, green or brown, a strong smell, or before 37 weeks. The details show on the Birth day row and the timeline.

Water broke on the contraction timer.
The contraction timer has a Water broke row at any week. Tap it to log the time and open the same sheet. Once logged, the row shows the time and details, and tapping it opens them again instead of logging a second one. The hospital call sheet's Copy and Share add a "Water broke:" line with the time and details.

Please try:
- Tap Water broke on Birth day or the contraction timer. Pick, change and clear the amount, color and odor.
- Pick pink, then green or brown, then a strong smell, and watch the call line. Nothing above it should move.
- Check the details on the other parent's phone.
- Copy the call sheet and paste it in Notes. Check the Water broke line.
- Delete it from the sheet and tap Undo.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md). They are build 78's 48 steps, unchanged, then 8 new steps:

- 49: Water broke on Birth day (37+ weeks) and on the contraction timer, and a second tap opening the same entry instead of logging another.
- 50: picking, changing and clearing amount, color and odor, and how the rows read.
- 51: the call line for green or brown, pink, a strong smell and before 37 weeks, with nothing above or below it moving.
- 52: the details on the other parent's phone.
- 53: the call sheet's Copy and Share carrying the Water broke line.
- 54: a caregiver sees none of it.
- 55: Delete and Undo.
- 56: logging offline, then reconnecting, with the conflict review's "Water: …" as an optional check.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. The water broke changes still need a look on a phone (steps 49 to 56).
- No test or typecheck was run for this release; #1084 and #1085 were gated through their own CI. The checks above are static (signing, entitlements, linked frameworks and binary contents). The changes weren't tried on a device from this build, and no write of `data.water` was made against production from this release.
- This release made no API deploy (Render deployed #1084 on its own), no migration and no production database reads or writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 78 to 79.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b79-2026-12-12/` (`eas-build.log`, `npm-ci.log`, `wait-and-build.sh`, `wait-and-build.out`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`, `worktree.txt`). The IPA, its extracted copy and this build's Xcode archive (`HfaBaby 2026-12-12 15.33.19.xcarchive`, build 79) were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. The load-wait and build process was claimed with `dev-lifecycle` and released after it exited. No `eas`, `xcodebuild` or `altool` process is left running.
