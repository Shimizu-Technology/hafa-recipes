# Håfa Baby family build 1.2.0 (74) TestFlight record

**Build number: 74, as expected.** `npm ci` ran first. The 1-minute load was 10.28 at the start, under the limit of about 30, so the build started at 07:28:01 local (Dec 11) in one attempt. EAS logged "Incremented buildNumber from 73 to 74". The build took about 15 minutes. Other sessions' headless browsers pushed the load to about 150 partway through, which slowed the build but did not break it.

Purpose: put two changes on Leon's and Kami's phones: #1063 (caregivers can see the parents' own doctor visits but can't change them) and #1064 (Baby opens on the phone's data when sign-in can't be reached).
Build source commit: `98cf9b42fc0db0c87425d6b89aba1a028e3fab87` (`origin/main`, the merge of #1064). It also includes #1062 (the build 73 record), which is docs only.
Previous family build: `1.2.0 (73)`, built from `e649aa752`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `73`, `72` and `71`, all `VALID`. This upload is `1.2.0 (74)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 73), run from a clean detached worktree at the commit above. It succeeded on the first attempt (07:28:01 to 07:43:07 local). EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (74) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (74) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (74) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) is the same as build 73's, line for line, apart from the build number and the `main.jsbundle` hash.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 and 73, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- Proof this build carries each change. Every string below was added by that PR's merge. It is absent from `baby-mobile` (tests and Markdown excluded) both at `e649aa752` (build 73) and at the merge's first parent, and it was found in `main.jsbundle`. Strings with a curly apostrophe are stored as UTF-16LE; the rest are UTF-8.
  - #1063: "Only parents can change their own visits." (`lib/visits.ts`, `lib/api.ts`), the fallback line, and " can change their own visits." (`lib/visits.ts`, `lib/api.ts`, `lib/outbox.ts`). The named line, "Only Kami and Leon can change their own visits.", is built from the parents' names when the app runs, so it isn't stored whole in the bundle.
  - #1064: the offline banner "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back." (`lib/offline-account.ts`, UTF-16LE) and "Can’t reach sign-in right now" (also the title in `app/_layout.tsx`, UTF-16LE).
  - Build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `6a696d6fc45da718323a21aff677b2e62f590b3e352c805a5edf1fa0b3f71856`.

## API gate

- No API change since #1063's merge (`0b2ccf02b`): `git diff 0b2ccf02b 98cf9b42f -- api` is empty. #1063 changed the API, and that change was deployed before this build.
- Service `srv-d4l28evgi27c73es0ag0` was read three times: at the start (21:27:15Z on Dec 10), before upload (21:43:30Z) and after `VALID`, right before attaching (21:49:45Z). Each time it was live on `0b2ccf02b9` (`dep-dcdb1817lnhs7387tllg`, finished 14:03:28Z on Dec 10), which includes `0b2ccf02b`, and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `hafa-recipes.com` and `clerk.hafa-recipes.com` were renewed and resolve again. `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` from 21:43:32Z to 21:45:51Z on Dec 10 with no server errors. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 and 73. It was held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `79c7f632-c7e9-4f6a-a6a5-8b2a30a85d8b`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 21:49:36Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 74, 73, 72 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Caregivers and your own visits.
Caregivers can see your and Kami's own doctor visits, but they can't change or delete them. The visit shows "Only Kami and Leon can change their own visits."

When sign-in is down.
If Håfa Baby can't reach sign-in, it opens what's saved on your phone after a few seconds, with a banner at the top. Feeds, the contraction timer and logs keep working, and your changes sync when sign-in is back. "Try again" and tapping the banner reconnect.

Please try:
Open build 74 once while online. Then turn on Airplane Mode, close Håfa Baby and open it again. It should open with the banner. Log a feed, turn Airplane Mode off and tap the banner. The feed should sync.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md): build 73's 11 steps, plus step 12 (a caregiver can't change Kami's visit) and step 13 (opening offline, then reconnecting from the banner).

## Not done

No test, typecheck or simulator run was done for this release; #1063 and #1064 were each gated through their own PR. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 73 to 74.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b74-2026-12-11/` (`eas-build.log`, `npm-ci.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and this build's Xcode archive were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process is left running.
