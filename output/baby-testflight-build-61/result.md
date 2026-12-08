# Håfa Baby family build 1.2.0 (61) TestFlight record

**Build number: 61, as expected.** The load gate held: `npm ci` first, then the 1-minute load was 11.09 at the first check, under the bar of about 15, so the build started straight away (load at start 10.28). EAS logged "Incremented buildNumber from 60 to 61". Nothing was cancelled or restarted.

Purpose: put the contraction-rule alert (#980) and visit papers and shots (#993) on Leon's and Kami's phones.
Build source commit: `b695fad7c125dddb56c999b9f2b90b49b9f5e08c` (`origin/main`, merge of #980, which also contains #993).
Previous family build: `1.2.0 (60)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (60)`, `VALID`. This upload is `1.2.0 (61)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0 line, Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (61) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 60) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (61) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (61) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- Widget signing: "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`. Entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`. Same as build 60. Widget Info.plist `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`; `aps-environment = production`, Time Sensitive notifications, same App Group, keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) has the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key; no `pk_test_` key. (The text `pk_test_` and `pk_live_` also appears inside Clerk's own "expected format" error message; those are not keys.)
- Proof this build carries #980 and #993: the bundle contains these strings, each once: "Set when to go", "Change when to go", "Minutes each lasts", "For how many hours" (the rule editor, `components/labor-rule.tsx`), "Dismiss this alert", "Rule matched · Show", "The alert counts each person’s own timing." and " plan for the last " (the banner and parked row, #980); "Add a paper or photo", "Shots at this visit" and "Keep without the visit link" (#993). `main.jsbundle` SHA-256: `d129c691901e3c5e036c3c33bc406d7185e46ca54e26299ee66f501741a0c63d`.

## API gate

- At upload time (02:10Z), Render service `srv-d4l28evgi27c73es0ag0` was still live on the #993 deploy (`2673b9954`), and #980 changes `api/` (`baby/router.py`, `baby/schemas.py`). Main's CI for `b695fad7c` was still running, so the build was uploaded but not attached.
- The `b695fad7c` deploy `dep-dcbmqk8u01pc73863ctg` went live at 02:39:09Z, about 29 minutes after upload. `/health` returned 200. The build was attached after that. Checked read-only through the Render API; nothing was deployed by this release.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key (`[Expo] EAS Submit`, read from EAS in memory) written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `2af6a652-9732-4576-9226-7f08da8d522d`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 4 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), now lists 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Contraction alert.
On the contraction timer, tap "Set when to go" and enter the rule your doctor gave you, for example 5-1-1 (5 minutes apart, each lasting 1 minute, for 1 hour). When your own timing meets that rule, the timer tells you: a banner under the Start button, a buzz, and a Lock Screen notice if notifications are on. It can come a little late, but it is built never to come early. If you dismiss it, it stays dismissed; "Rule matched · Show" brings it back. With two phones, each person's taps count only for that person, and the alert waits until a phone has all of the timings before it checks.

Visit papers and shots.
On a checkup, tap "Add a paper or photo" to keep an after-visit summary, a handout or the vaccine card in 2 taps. PDFs can be up to 2 MB and photos up to 8 MB. Record shots under "Shots at this visit". Caregivers don't see the papers.

Please check.
On Today, scroll all the way to the bottom. Tell us whether it scrolls smoothly and whether any tiles hide behind the quick-log tiles at the bottom.
```

## Not done

No test, typecheck or simulator run was done for this release (#980 and #993 were gated through their own PRs). The checks above are static (signing, entitlements, binary contents); none of the new screens were exercised on a device from this build. No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The EAS remote build-number counter moved 60 → 61.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b61-2026-12-08/` (`eas-build.log`, `altool-upload.log`, `ship.log`, `render-wait.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed. No processes are left running.
