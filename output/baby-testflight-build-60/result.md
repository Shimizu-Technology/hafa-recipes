# Håfa Baby family build 1.2.0 (60) TestFlight record

**Build number: 60, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 17 to 33 at the start and spiked to 184 from other work on the machine. I polled in the foreground in chunks under 10 minutes until it read 12.06 (about 14 minutes in), then started the build (load at start 11.66). EAS logged "Incremented buildNumber from 59 to 60". Nothing was cancelled or restarted.

Purpose: put who-logged and the formula/breast-milk split (#981), growth from birth with measurements (#982), and diaper photos and health concerns (#985) into Leon's and Kami's phones. The contraction alert is not in this build.
Build source commit: `69155c7c182a55cc15d6a02dc13883a1ca96ca41` (`origin/main`, merge of #985; the required minimum). The API was already deployed at this commit (dep-dcbfild6e07s73e4gfmg); no API deploy was made.
Previous family build: `1.2.0 (59)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (59)`, `VALID`. This upload is `1.2.0 (60)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0 line, Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (60) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 59) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (60) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (60) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 59. Widget Info.plist `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`; `aps-environment = production`, same App Group, keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) has the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key; no `pk_test_` key.
- Proof this build carries #981, #982 and #985: the bundle contains these strings, each once: "No changes yet" (the diaper "Last by …" line, #981), "Last by" (#981), "Formula" (#981), "Optional note about these measurements" (the checkup/growth Measurements section, #982), "What did you notice?" (Add → Health concern, #985), "Health concern" and "Photos in the app" (the doctor summary, #985). `main.jsbundle` SHA-256: `80e5ec2cbdacd7629ee9c31b23c0aa77ddc58b7849b25e4839d23c14cc0b2141`.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key (`[Expo] EAS Submit`, read from EAS in memory) written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `9d92512e-bbd0-4449-91fa-4d0b076ac6a9`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Who logged it.
On shared entries, every feed, diaper and journal row now says "You", "Leon" or "Kami". Today's last feed ends with who logged it. The diaper line has two lines: the counts, then "Last by …" (or "No changes yet").

Formula vs breast milk.
Feeding stats now have a Bottles line: formula and breast milk counts and amounts.

Growth from birth.
The birth screen takes weight, length and head size, and they become the first growth points. Growth turns on once the baby is born. Each checkup has a Measurements section. Growth shows one timeline by age. The four main buttons at the bottom of Today never move: Growth and other trackers sit just above them.

Photos and health concerns.
After logging a diaper, you can add a photo from its page or from Edit. Logging a diaper is still two taps. To log a health concern, go to Add → Health concern ("What did you notice?"), add a note and photos, and it's shared between the two of you. The doctor summary lists concerns as text, with "Photos in the app". Diaper photos and concerns are for parents only.

The contraction alert isn't in this build yet. It comes next.
```

## Not done

No test, typecheck or simulator run was done for this release (#981, #982 and #985 were gated through their own PRs). The checks above are static (signing, entitlements, binary contents); none of the new screens were exercised on a device from this build. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 59 → 60.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b60-2026-12-08/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `what-to-test.txt`, `load-at-start.log`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. No processes are left running.
