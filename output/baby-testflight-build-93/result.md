# Håfa Baby family build 1.2.0 (93) TestFlight record

**Build number: 93, as expected.** `npm ci` ran first. The 1-minute load was 33.65 at the start (06:39:41 local, Dec 20) and peaked at 61.62 during the wait, so the build waited for it to fall under about 30. It reached 27.02 at 06:44:12 local and the build started then, in one attempt. EAS logged "Incremented buildNumber from 92 to 93". The build took about 11 minutes.

This is the first build since 80 with a repo record. Builds 81 to 92 went to TestFlight without one. Build 92 was built from `9c044de72` (the merge of #1280) and build 91 was skipped: a failed local build moved EAS's counter, and `eas build:version:set` can't run non-interactively. This release follows build 92's process (same helper scripts, `--output` to a known IPA path, and an exit code read from `build-finished.txt`), with build 80's load wait in front of it.

Purpose: put #1291 (Bottle good for 1 hour) and #1296 (Ask's busy-day recap and its new failure message) on Leon's and Kami's phones. It is also the first binary with #1294's over-the-air updates. Everything Baby merged after build 92 ships here for the first time:

- **#1291 Usual formula bottle and Bottle good for.** A baby's Edit details has "Usual formula bottle". With it set, the Bottle panel shows "Made 60 mL", "Drank" and "Leaves 25 mL · good for 1 hour". While a leftover is good, it offers "From the leftover, 25 mL" or "New bottle", and a feed from the leftover keeps the first bottle's hour ("keeps its hour"). Today's Last fed card counts down "Bottle good for 42 min · 25 mL left", then "Bottle past 1 hour · Toss the 25 mL left", and drops the line 30 minutes later. Clearing the size says "Cleared usual bottle size." Formula only. Feeds write `made` and `from_bottle`, which the API accepts from #1289.
- **#1296 Ask.** The API now answers "Summarize the last 24 hours" on a day with more than 12 entries (the old cap of 12 citations threw the answer away). A failed Ask now says "Ask couldn’t answer just now. Try again in a minute." instead of the save-failure message.
- **#1288 Feeding widget.** The home widget is Feeding only: Bottle, Left and Right before a feed (Bottle opens Add's Bottle panel), Pause/Resume, Switch and Stop during one. The diaper buttons and the diaper line are gone. Switch works without a Live Activity on this phone.
- **#1290 One-tap logs send at once.** A one-tap log reaches the other phone in a few seconds instead of after the Undo window. Undo deletes it, and asks "Changed on the other phone. Still delete?" if the other phone changed it.
- **#1281 Faster sync while both phones are open,** and Stats, Trends and the Doctor summary update on their own.
- **#1282 and #1283 Stats.** Stats opens on At a glance, with a feeding mix by count, Busiest times, logs by day and Nursing/Breast milk/Formula filters.
- **#1284 Ask** shows the question at once and waits honestly for a slow answer.
- **#1294 Over-the-air updates** (see below). Settings shows "Built-in" beside the build number.

API-only merges in the same range, already live on Render: #1285, #1286, #1287, #1289 and #1292. #1293 is Workouts only.

Build source commit: `210c6b47300ba56be0cb53878c07bccdc36d860e` (`origin/main`, the merge of #1292). `origin/main` was still `210c6b473` at the start and right before upload.
Previous family build: `1.2.0 (92)`, built from `9c044de72`.

Changes in `baby-mobile` since build 92 (`git log 9c044de72..210c6b473 -- baby-mobile`), by merge: #1282, #1283, #1284, #1281, #1288, #1290, #1294, #1291 and #1296.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `92`, `90`, `89`, `88` and `87`, all `VALID`. They were read at the start and again right before upload. EAS's remote counter read 92 (`eas build:version:get`). This upload is `1.2.0 (93)`.

## Build

- `npm ci` in `baby-mobile` first (777 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-93.ipa` (Node 22.14.0 from nvm), run from a clean detached worktree at the commit above. It succeeded on the first attempt (06:44:12 to 06:55:05 local). `npx tsc --noEmit` also passed in that worktree before the build.
- The load wait and build ran as one background process (`build.sh`). It was claimed with `dev-lifecycle` and released after it exited.
- EAS loaded `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_CLERK_ENVIRONMENT` and `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` from its production environment and `EXPO_PUBLIC_APP_ENV` and `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE` from the family profile. They were read, not changed.
- Feature flags are unchanged at `210c6b473`: `baby_child_roster_review_enforced`, `baby_child_roster_review_ui_enabled` and `baby_ask_v2_enabled` default to `False` in `api/app/config.py`, so roster switches stay held for #1223. Ask actions aren't on `main`, so Ask can only read.

## Over-the-air updates (#1294)

#1294 gives Baby `expo-updates` 57.0.29 with `runtimeVersion: { policy: "fingerprint" }`, `checkAutomatically: "ON_LOAD"` and `fallbackToCacheTimeout: 0`, and the `family` build profile listens on channel `family`. The build matches it:

| What | In build 93 | #1294 says |
| --- | --- | --- |
| Update channel | `Expo.plist` `EXUpdatesRequestHeaders = {"expo-channel-name":"family"}` | `family` profile → channel `family` |
| Runtime version | `5343416b8c2b4f4681de8808d30d9b7859691d51` (`EXUpdatesRuntimeVersion = file:fingerprint`, read from `EXUpdates.bundle/fingerprint`) | the fingerprint of this commit's family config |
| Check and wait | `EXUpdatesCheckOnLaunch = ALWAYS`, `EXUpdatesLaunchWaitMs = 0`, `EXUpdatesEnabled = true` | check on launch, never wait |
| Update URL | `https://u.expo.dev/12a0a2fa-0a4e-404e-b0d5-62e737eb859d` | the project's `u.expo.dev` URL |
| Audience | `extra.healthAudience = "private-family"` | part of the fingerprint, so public binaries never share it |

- The runtime version was checked three ways, and they match. EAS logged "Resolved runtime version: 5343416b8c2b4f4681de8808d30d9b7859691d51". The IPA's bundled `fingerprint` file holds the same hash. Before the build, `node scripts/publish-update.mjs family --message … --dry-run` (with `EAS_BIN=/opt/homebrew/bin/eas`) from the same worktree printed "Commit 210c6b473 · runtime fingerprint 5343416b8c2b4f4681de8808d30d9b7859691d51". So a family update published from this commit's native config would reach build 93, and only family builds with this fingerprint.
- The dry run read EAS production's variables with `eas env:list` (read-only) and printed only key names: the three `EXPO_PUBLIC_*` keys were present and passed the production checks. It ended with "Dry run: nothing was published."
- The embedded bundle is update `b4a82e84-726c-42b3-89eb-f1e59ae2078b` (from `EXUpdates.bundle/app.manifest`), and Settings shows "Built-in" while it runs.
- Side effect: because the family profile now names a channel, this build logged "Created update channel "family" and branch "family"" on the EAS project. That created the channel record only. **No OTA update was published**, and the channel has no updates.

## IPA verification (`baby-93.ipa`, deleted after upload)

IPA SHA-256: `6f5cd28efcc27682e6f69c6d6a62be5f143f5bee025e0ef0bfd87d59dcab53de`.

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (93) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (93) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (93) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) matches build 92's line for line, apart from the build number (checked with `diff`; the only other line that differs is the script's own path in a "no gesture framework" glob message).
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the App Group `group.com.shimizutechnology.hafababy`, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The widget keeps the App Group and its `.care` keychain group, and its Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once. The `pk_live_` count is 3 and `pk_test_` is 2, the same as builds 90 and 92: one real `pk_live_` key, and the rest are bare prefixes with nothing after them.
- `expo-updates` is linked statically: the main binary names `EXUpdates` 15 times, and there's no separate framework.
- The gesture handler is still linked, as in build 92: `RNGestureHandlerModule` 7 times and `RNGestureHandlerButton` 57 times in `HfaBaby`, and `RNGestureHandlerModule` once in `main.jsbundle`.
- **Proof this build carries the new changes (`210c6b473`).** Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `9c044de72` (build 92) and at its merge's first parent, present at `210c6b473`, and found in `main.jsbundle`:
  - #1291: "good for 1 hour" (1 as UTF-8, 2 as UTF-16LE), "past 1 hour" (1 and 1), "keeps its hour", "Nothing left over", "From the leftover, " (the start of its template), "Cleared usual bottle size." and "Set how much formula you make per bottle. Log what was drunk, and Today counts down the leftover for 1 hour.", each once as UTF-8. Today's lines: "Bottle good for " once as UTF-8, and "Bottle past 1 hour · Toss the " once as UTF-16LE (the middle dot makes Hermes store it that way).
  - #1296: "Ask couldn’t answer just now. Try again in a minute." once, as UTF-16LE (the curly apostrophe).
  - #1288: "/add?open=bottle&link=" (the widget's Bottle link, the start of its template) once, as UTF-8. In the widget binary `HafaBabyCareWidget`, "hafababy://bottle" and the new gallery description "Start a breastfeed or log a bottle." appear once each, and build 92's "Last feed and diapers" is gone.
  - #1294: "Built-in" once, as UTF-8.
- Earlier builds' strings are still present: build 92's "starts after a full day is logged", "Busiest times", "Compare days" and "Daily patterns", build 80's "It was a false alarm", "Marked as a false alarm", "Possible water break (false alarm)", "Marked false alarm" and "False alarm · ", and every other string build 80's record checked. One string has new wording: build 77's "A Photos row, until you choose some" became "Photos & papers, until you choose some photos for Today" in #1104 (shipped before build 92), and the new wording is present.
- `main.jsbundle` SHA-256: `426c9916e3822dd28e3b376a762ecc22f7edec153d9c72c674ba23b60e2fd2fd`.

## API gate

- The app writes `made` and `from_bottle` on formula feeds, which production accepts only from #1289 (`3fa62957`). So the upload waited on #1289 being live.
- At the start (20:37:56Z on Dec 19), service `srv-d4l28evgi27c73es0ag0` was live on `b1662ef1da` (#1296's merge, `dep-dcjee5tbedkc73b4nsvg`), which contains `3fa62957`. `/up` and `/health` returned 200, an unauthenticated `GET /api/v1/baby/bootstrap` returned 401, and `https://clerk.hafa-recipes.com/v1/environment` returned 200.
- Right before upload (20:55:52Z), the same deploy was live and the same four checks gave 200, 200, 401 and 200.
- After `VALID` and the attach (21:01:24Z), Render had deployed `210c6b4730` (#1292) by itself (`dep-dcjevd8473hc73cujadg`, trigger `new_commit`, live at 20:59:02Z). `/up` and `/health` returned 200 and bootstrap 401. Nothing was redeployed by hand. The Render key was read from the CLI's config and never printed.
- This release didn't connect to the production database.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 20:58:18Z on Dec 19 with no server errors (38,369,847 bytes in 23.9 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as earlier builds. It was held in memory and written to a `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `2469cf47-8758-4f65-ba1e-61d3b83319fe`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 21:01:03Z).
- Group: **`Håfa Baby — Leon`** (internal, not auto-access, 2 testers, the app's only group), attached with 204. It now lists 93, 92, 90 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist). What to Test was written once the build was `VALID`, before the attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after the write and again after the attach, and matches the text below. It was written before review; `device-checks.md` adds what it leaves out: noting the baby's usual bottle size before testing and putting it back afterwards (step 74a).

```
Please update both phones and check that your existing records look right. Use test entries only. If you see the wrong child, stop before saving and tell us which screen you opened.

- Usual bottle: in Settings > Your little ones > the baby > Edit details, set "Usual formula bottle" (for example 60 mL).
- Bottle good for 1 hour: log a formula bottle. Today's Last fed card counts down "Bottle good for ... min" with what's left. Log the next feed "From the leftover": it takes from the same bottle and keeps the first bottle's hour. At the hour it says "Bottle past 1 hour · Toss the ... left". Breast milk bottles don't count down.
- Try a leftover feed from the other phone, edit and delete the bottle, Undo, and logging offline then reconnecting.
- Widget: the home widget is now Feeding only, with Bottle, Left and Right.
- One-tap logs reach the other phone within a few seconds. Undo still takes them back.
- Stats opens on At a glance.
- Ask: "Summarize the last 24 hours" on a busy day should answer. If Ask fails it now says "Ask couldn't answer just now. Try again in a minute." Ask can't change your records in this build.
- Settings shows "Built-in" beside the build number. This build can take app updates later; none has been sent.

Skip anything that could affect real care records. Please don't delete real entries or change family access for testing.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md). They are build 80's 63 steps, with corrections for what changed since, then 15 new steps:

- 64 to 74: the usual bottle, the countdown, a leftover feed keeping the first bottle's hour, the hour passing, a leftover from the other phone, editing and deleting the bottle, Undo, offline and reconnect, a breast-milk bottle, Ask's busy-day recap, and nothing moving (UI-07).
- 75 to 78: the Feeding widget, one-tap logs on the other phone, Stats' At a glance, and "Built-in" in Settings.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run. The new changes still need a look on a phone (steps 64 to 78).
- No vitest run for this release; each PR was gated through its own CI. `npx tsc --noEmit` passed. The checks above are static (signing, entitlements, update config, linked frameworks and binary contents). Nothing was tried on a device from this build, and no write of `made` or `from_bottle` was made against production from this release.
- No OTA update was published, and no `eas update` was run. The publish script ran only with `--dry-run`.
- This release made no API deploy (Render deployed #1292 on its own), no migration and no production database reads or writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 92 to 93, and EAS now has a `family` update channel and branch.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release.jK58ICsu/` (`build.sh`, `build.out`, `load-wait.log`, `build-started.txt`, `build-finished.txt`, `eas-build.log`, `npm-ci.log`, `tsc.log`, `version.log`, `flags-check.log`, `sha.txt`, `worktree.txt`, `pre.log`, `pre-upload.log`, `group-pre.log`, `group-post.log`, `render-check-start.log`, `render-check-after.log`, `ota-dry-run.log`, `ota-check.log`, `verify-ipa.sh`, `verify-ipa.log`, `verify-diff.log`, `ipa.sha256`, `strings.py`, `strings.log`, `widget-strings.log`, `asc-lib.mjs`, `check2.mjs`, `group.mjs`, `upload.mjs`, `upload.log`, `upload-started.txt`, `upload-finished.txt`, `ship.mjs`, `ship.log`, `what-to-test.txt`, `wtt-readback.mjs`, `wtt-readback.log`, `cleanup.txt`). The IPA, its extracted copy and this build's Xcode archive (`HfaBaby 2026-12-20 06.47.26.xcarchive`, build 93) were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. The load-wait and build process was claimed with `dev-lifecycle` and released after it exited. No `eas` or `altool` process from this release is left running.
