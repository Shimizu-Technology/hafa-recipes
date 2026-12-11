# Håfa Baby family build 1.2.0 (76) TestFlight record

**Build number: 76, as expected.** `npm ci` ran first. The 1-minute load was 97.45 when the build was ready, so the build waited for it to fall under about 30. It reached 27.45 at 14:26:24 local (Dec 11), and the build started then, in one attempt. EAS logged "Incremented buildNumber from 75 to 76". The build took about 12 minutes.

Purpose: put #1072 on Leon's and Kami's phones. In the album, Remove now only ever removes photos. "Delete the empty moment too" is offered only when the moment would be left with nothing on it, and "Remove photo" is the default. Otherwise a parent sees the line "To delete the whole moment, open it." Deleting an entry or a visit from its own page now names what goes with it, for example "Delete this moment and its 8 photos?" or "its 3 files?", counting photos still uploading. Why: on build 75, Leon lost 8 photos by choosing "Delete moment too" from one photo.
Build source commit: `9dcb7fec44ecf9df1d9404ea317ba7b3b677ef45` (`origin/main`, the merge of #1072). Since build 75's `f71847e0d` it also includes #1071 (the build 75 record) and #1073 (the Recipes 132 and Workouts 53 records), both docs only.
Previous family build: `1.2.0 (75)`, built from `f71847e0d`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `75`, `74` and `73`, all `VALID`. They were read at the start and again right before upload. This upload is `1.2.0 (76)`.

## Build

- `npm ci` in `baby-mobile` first (770 packages), then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 to 75), run from a clean detached worktree at the commit above. It succeeded on the first attempt (14:26:24 to 14:38:16 local). Baby has no over-the-air updates, so this is a full native build. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (76) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 73) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (76) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (76) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- The verification output (bundle ids, profiles, signing and every target's entitlements) is the same as build 75's, line for line, apart from the build number and the `main.jsbundle` hash.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, the keychain groups `.share` and `.care`, and the associated domains `webcredentials:clerk.hafa-recipes.com` and `applinks:shimizu-technology.com`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in builds 72 to 75, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- `Frameworks/ExpoImageManipulator.framework` (added in build 75) is still in the app, signed with the same distribution identity and team.
- Proof this build carries #1072 (`9dcb7fec4`). Every string below is absent from `baby-mobile` (tests and Markdown excluded) at `f71847e0d` (build 75) and at the merge's first parent, present at `9dcb7fec4`, and found once in `main.jsbundle` as UTF-8. None has a curly apostrophe, so none is stored as UTF-16LE.
  - "Delete the empty moment too" and "Delete the empty moments too" (`app/photos.tsx`).
  - ": no words and no other photos." (`app/photos.tsx`), the end of "Nothing else is on its moment: no words and no other photos."
  - "To delete " (stored as "\n\nTo delete ") and " whole moment, open it." (`app/photos.tsx`). The quiet line "To delete the whole moment, open it." is a template (it says "a whole moment" when several photos are picked), so Hermes stores it in these two pieces, not whole.
  - "Delete this event and its " (`components/delete-entry.tsx`), the start of a visit's "Delete this event and its 3 files?". The entry question "Delete this moment and its 8 photos?" is built from pieces ("Delete this ", " and its ") that other screens already used, so it doesn't prove the change by itself.
- #1069's old choices are gone. "Delete moment too" (the standalone button label), "Delete moment too: the whole moment is deleted.", "Remove photo only" and "Remove photos only" were in build 75's source and are not in this `main.jsbundle` at all, in UTF-8 or UTF-16LE. At `9dcb7fec4`, "Delete moment too" survives only in a code comment in `lib/album.ts`, which Hermes doesn't keep.
- Earlier builds' strings are still present: build 75's "Open this photo", "Opens it full screen", "Uploading " and "This moment couldn’t be deleted here. Open it to change it." (UTF-16LE), build 74's "Only parents can change their own visits." and "Can’t reach sign-in right now. Your changes are saved on this phone and will sync when it’s back.", build 73's "Buttons & cards", "Needs a category" and "Håfa is slow. Showing what’s on this phone for now.", build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital".
- `main.jsbundle` SHA-256: `b81759889128b68408e658052a0732c9e98eadae8d56b0c71b66b9ad998b8a9c`.

## API gate

- `api/` has no changes between `f71847e0d` and `9dcb7fec4`, checked at the start and again on the latest `origin/main` before upload. This release needed no new deploy.
- Service `srv-d4l28evgi27c73es0ag0` was read at the start (04:20:45Z on Dec 11), before upload (04:38:40Z) and after `VALID`, right before attaching (04:45:34Z). Each time it was live on `f71847e0d4` (`dep-dcdmfee0tbcc73d81qu0`, live since 03:04:08Z), which contains `f71847e`, and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- Sign-in: `https://clerk.hafa-recipes.com/v1/environment` returned 200 at all three checks, and `https://hafa-recipes.com` returned 200 at the start and before upload.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, finishing at 04:41:39Z on Dec 11 with no server errors (36,432,236 bytes in 40.8 s). The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as builds 72 to 75. It was held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `6f38db8b-e6ac-40d3-bfb6-8118f309e2ea`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 04:45:28Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 76, 75, 74 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Remove only removes the photo.
In Photos, Remove now only takes the photo off its moment. The moment and its words stay, and you can Undo. If the moment would be left with nothing on it at all, you're also offered "Delete the empty moment too", but "Remove photo" is the default.

Deleting a whole moment.
To delete a whole moment, open it and delete it there. It now says what goes with it, for example "Delete this moment and its 8 photos?". Photos still uploading are counted too. A visit's delete does the same, for example "its 3 files".

Please try:
- In Photos, remove one photo from a moment that has words or other photos. You should only see Keep and Remove, with "To delete the whole moment, open it." Then tap Undo.
- On a test moment with one photo and nothing else, remove that photo. "Remove photo" should be the bold choice.
- Open a moment with photos and tap Delete. Check the photo count, then tap Keep entry.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md): build 75's 21 steps, with steps 16 and 17 replaced by the new remove checks (removing a photo from a moment that keeps something, removing the only photo of an empty moment, and the moment page's delete naming its photos). Steps 19 and 21 are updated to match.

## Not done

- No simulator smoke test. The built IPA is an App Store device build, which a simulator can't run, so a smoke test would have needed a second full native build for the simulator. #1072's album and delete questions still need a look on a phone (steps 16, 17, 19 and 21).
- No test or typecheck was run for this release; #1072 was gated through its own PR. The checks above are static (signing, entitlements, linked frameworks and binary contents). The change was not tried on a device from this build.
- This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 75 to 76.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b76-2026-12-11/` (`eas-build.log`, `npm-ci.log`, `wait-and-build.sh`, `load-wait.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre.log`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and this build's Xcode archive were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process is left running.
