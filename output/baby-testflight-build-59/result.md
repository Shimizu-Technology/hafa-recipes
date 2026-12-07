# Håfa Baby family build 1.2.0 (59) TestFlight record

**Build number: 59, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 50 and took about 17 minutes to settle. It bounced between 15 and 40 on the way down. I polled in the foreground until it read 14.61, then started the build (load at start 13.84). EAS logged "Incremented buildNumber from 58 to 59". Nothing was cancelled or restarted.

Purpose: put the even-spacing-under-every-title work (#969) into Leon's and Kami's phones.
Build source commit: `ae5ca3c4ff4acc66b249b3f7194d452b627bc859` (`origin/main`, merge of #969; the required minimum). No API deploy was needed: this is app-only.
Previous family build: `1.2.0 (58)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (58)`, `VALID`. This upload is `1.2.0 (59)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0, Node 22.12.0). It took about 12 minutes and succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (59) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 58) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (59) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (59) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile, portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 58. Widget Info.plist `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`; `aps-environment = production`, same App Group, keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) has the production API `https://recipe-api-x5na.onrender.com` once and exactly one Clerk key, `pk_live_…`. `pk_test_` appears only inside Clerk's own error text ("expected format: pk_test_... or pk_live_..."), not as a key.
- Proof this build carries #969: the bundle contains the property name `scrollToRest` (once), the new `Screen` prop that Add uses to scroll back to the top. It's not in the source at build 58's commit. I did not compare bundle hashes (build 58's IPA wasn't kept); this build's `main.jsbundle` SHA-256 is `238caeb85e24dd2b6949ed342672f43cad7b05602e6edc83cd5b4b07b1310bc2`.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key (`[Expo] EAS Submit`, read from EAS in memory) written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `256d756f-4531-4fda-896d-facea864f200`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Even spacing under every title.
Every screen now starts the same small gap below its header: Contractions, Kicks, People to call, Settings, Add and the journal. Before, some sat right against the header and Add had a big empty space. On Add, opening a tracker scrolls back to the top so the panel starts in the same place.

Everything from build 58 is unchanged.
```

## Not done

No test, typecheck or simulator run was done for this release (#969 was already merged and gated through its own PR). The checks above are static (signing, entitlements, binary contents); the new spacing and the Add scroll-to-top have not been exercised on a device from this build. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 58 → 59.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b59-2026-12-07/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `what-to-test.txt`, `load-at-start.log`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. No processes are left running.
