# Håfa Baby family build 1.2.0 (73) TestFlight record

**Build number: 73, as expected.** `npm ci` ran first. The 1-minute load was 17.78 at the start, under the limit of about 30, so the build started at 20:52:43 local in one attempt. EAS logged "Incremented buildNumber from 72 to 73". The build took about 11 minutes.

Purpose: put the follow-up batches and the build 73 QA fixes on Leon's and Kami's phones: #1049 (contractions and fever call), #1050 (a faster album), #1051 (sheets, double-tap guard, largest text), #1053 (API, already deployed), #1055 (Today strip recovery, Photos for Today, duplicate photos, renames), #1056 and #1058 (Edit opens the editor, Delete at its bottom with Undo), #1057 (widget Undo by side, widget access ends on sign-out and account switch), #1060 (QA layout and copy fixes) and #1061 (F1, F4, F5 and P3 from the QA run).
Build source commit: `e649aa752987b0ca200c7d5da43ef43632fe4a06` (`origin/main`, the merge of #1061). It also includes #1047 (the build 72 record) and #1059 (the build 73 QA record), both docs only.
Previous family build: `1.2.0 (72)`, built from `b43d6ae57`.

## Build number

- App Store Connect's latest Håfa Baby builds before this release were `72`, `71` and `70`, all `VALID`. This upload is `1.2.0 (73)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.14.0 from nvm, as for builds 71 and 72), run from a clean detached worktree at the commit above. It succeeded on the first attempt (20:52:43 to 21:04:12 local). EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (73) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 72) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (73) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (73) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. These match build 72. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group. All match build 72.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key. As in build 72, a plain text search also matches `pk_live_` twice more and `pk_test_` twice; all four are bare prefixes with nothing after them, so they are not keys.
- Proof this build carries each batch. Every string below was added by that batch's merge. It is absent from `baby-mobile` (tests and Markdown excluded) both at `b43d6ae57` (build 72) and at the merge's first parent, and it was found in `main.jsbundle`. Strings with a curly apostrophe or "å" are stored as UTF-16LE; the rest are UTF-8.
  - #1049: "After hours or emergency (optional)" (`app/people.tsx`); "That photo is already here, so it wasn’t added again." (`app/edit.tsx`, UTF-16LE).
  - #1050: "Today didn’t change." (`app/photos.tsx`, UTF-16LE). Most of #1050 is speed work with no new words.
  - #1051: "How to use Håfa Baby" (UTF-16LE), "Make the words bigger" and "Log a feed, diaper or sleep" (`app/help.tsx`).
  - #1055: "Buttons & cards" (13 files, including `app/what-shows.tsx`), "Needs a category" (`app/(tabs)/library/index.tsx` and others) and "Moved back to Needs a category." (`lib/suggestions.ts`).
  - #1056: "You can undo this right after." (`components/delete-entry.tsx`).
  - #1057: "Reconnect the widget in Håfa Baby" (`lib/care-widget.ts`, UTF-16LE).
  - #1058: "You’re no longer in this family, so these photos can’t be for that baby." (`app/edit.tsx`, UTF-16LE).
  - #1060: "Håfa is slow. Showing what’s on this phone for now." (`app/search.tsx`, UTF-16LE).
  - #1061: "Håfa Baby couldn’t open what’s saved on this phone. Nothing was removed." (`lib/vault.ts`, UTF-16LE).
  - #1053 changed only the API. #1061's caregiver change (F5) hides existing buttons and adds no words.
  - Build 72's "Choose for Today" and "Photo of a paper", build 71's "Search everything", build 70's "Load older logs", build 69's "Photos for Today" and build 68's "Left for the hospital" are still present.
- `main.jsbundle` SHA-256: `9db2e1c3d2b82c89ec906bd6bad1873444a25fc6c327fbf0771aded1abb933bb`.

## API gate

- No API change since #1050's merge (`56fe274ae`): `git diff 56fe274ae e649aa752 -- api` is empty.
- Service `srv-d4l28evgi27c73es0ag0` was read three times: at the start (10:52:12Z on Dec 10), before upload (11:05:00Z) and after `VALID`, right before attaching (11:16:44Z). Each time it was live on `56fe274ae1` (`dep-dcd307gm7kps739l29u0`, finished 04:54:56Z on Dec 10), which includes `56fe274ae`, and `/health` returned 200. The Render key was read from `~/.render/cli.yaml` and never printed.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` from 11:05:06Z to 11:10:23Z on Dec 10 with no server errors. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from the account's key list by id `a1ec0569-…`, the same way and the same key as build 72. It was held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `22684e81-37ae-4c13-a96c-352fcfb334aa`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (by 11:16:34Z).
- Group: **`Håfa Baby — Leon`** (internal), attached with 204. It now lists 73, 72, 71 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set once the build was `VALID` and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`). It was read back after each write and matches:

```
Photo album.
The album is much faster. When you come back to it, the photos show at once. Tapping a photo opens it straight away, and Show on Today and Remove happen as soon as you tap.

Edit.
Edit now opens the editor directly. Delete is at the bottom of the editor, and you can Undo it.

Photos on Today.
If a photo didn't load while you were offline, it comes back once you're online. Photos for Today saves exactly the ones you ticked. If you pick a photo that's already on an entry, the app tells you and doesn't add it twice.

New names.
"What shows" is now "Buttons & cards". In Saved, "Uncategorized" is now "Needs a category".

Fever call.
The fever card calls the after-hours number first. In People to call, the doctor has an "After hours or emergency" box.

Contractions.
Alerts are steadier, and the Call button stays in the same place under Start and Stop.

Small forms.
Small forms open as a sheet over the page. Tapping Save twice saves only once.

Largest text size.
Search, the buttons on Today and the iPhone SE screens fit better with the biggest text.

Widgets and the feed Live Activity.
Undo puts the feed back on the right side. Signing out or switching accounts turns off the widget's access on that phone.

Caregivers.
Caregivers no longer see Kami's own weight, blood pressure or vitamin buttons.

Reinstalling.
Deleting and reinstalling the app no longer shows a technical error.

Please try:
Open the album, leave and come back, and tap a photo. Then edit an entry and use Delete and Undo at the bottom.
```

## Checks for real phones

The checks only Leon and Kami can do on their own iPhones are in [`device-checks.md`](device-checks.md): the widget and Live Activity steps from #1057, plus the fever dial, a re-picked photo on an iOS 18 phone and the iPhone SE at the largest text from the build 73 QA run.

## Not done

No test, typecheck or simulator run was done for this release; each batch was gated through its own PR, and the pre-release QA is in `output/baby-qa-build-73/result.md`. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission and no external TestFlight submission. It changed no EAS environment variables or credentials. The EAS remote build-number counter moved from 72 to 73.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b73-2026-12-10/` (`eas-build.log`, `npm-ci.log`, `load-at-start.log`, `build-started.txt`, `build-finished.txt`, `sha.txt`, `ipa-verify.log`, `verify-ipa.sh`, `strings.log`, `strings.py`, `render-check.log`, `render.py`, `pre-upload.log`, `pre.mjs`, `asc-lib.mjs`, `upload.mjs`, `upload-started.txt`, `upload-finished.txt`, `altool-upload.log`, `ship.mjs`, `ship.log`, `ship-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and this build's Xcode archive were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process is left running.
