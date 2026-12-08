# Håfa Baby family build 1.2.0 (67) TestFlight record

**Build number: 67, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 35.67 right after it, so the build waited. It read 14.68 at 08:20:07 local, under the limit of about 15, and the build started. I stopped that first attempt about 20 seconds in, before EAS touched the build number, because I had given its background shell a 10-minute limit that a local build can overrun. No `eas` or `xcodebuild` process was left, the worktree was still clean, and the counter was still 66. The build restarted at 08:20:31 (load 14.61), and EAS logged "Incremented buildNumber from 66 to 67". The stopped attempt's log is kept as `eas-build-aborted-attempt.log`.

Purpose: put #1014 (the v3 join notice), #1015 (full-height log sheet, fixed contraction Call) and #1016 (the Welcome card with birth photos and hospital papers) on Leon's and Kami's phones.
Build source commit: `e84511cb52e25a4043edb4003be03d7be1454e0d` (`origin/main`, the merge of #1016; it includes the #1014 merge `91e5f65f6` and the #1015 merge `7f816d9bf`).
Previous family build: `1.2.0 (66)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (66)`, `VALID`. This upload is `1.2.0 (67)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. The restarted run succeeded. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (67) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 66) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (67) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (67) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 66. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` text is Clerk's own "expected format: pk_test_..." error messages.
- Proof this build carries the new work. Each string was copied from the source at `e84511cb5` and found in `main.jsbundle` (strings with curly quotes or arrows are stored by Hermes as UTF-16):
  - #1016: "Welcome, " (`lib/birth.ts`), "Photos of " (`components/this-week.tsx`) and "Hospital papers" were each found once as UTF-8. "Welcome, " and "Hospital papers" were already in the source before #1016 (`lib/birth.ts`, `app/child.tsx`), so they don't prove #1016 by themselves. "Photos of " is new in #1016, and so are these two, also found: "Photos and PDFs of the papers. Only parents see them." (once, UTF-8) and "Of the baby and what’s going on. Shared with your family; caregivers only if you choose." (once, UTF-16LE).
  - #1014: the whole v3 `familyNotice` from `lib/family.ts` ("Shared family entries are available to every parent … Anything marked Just me stays private.") was found once as UTF-16LE, and so was its new sentence "A parent’s new entries start shared with the family." That sentence is absent from the source before #1014 (`91e5f65f6^1`).
  - #1015 changes layout only (`app/_layout.tsx`, `app/contractions.tsx`, `components/labor-rule.tsx`); its diff adds no user-facing string, so there's no string to check. It is in the build because the source commit includes its merge.
- `main.jsbundle` SHA-256: `e4691229dcface4f34862c483ac49f002e8b70bb258c0f9e96416b965bb0d81f`.

## API gate

- #1014 changes the API: the join notice is now v3, and create/invite sends `?disclosure_version=3`. So this build was attached only after the API that serves v3 was live. I read the Render API read-only at upload time (22:30Z on Dec 8): service `srv-d4l28evgi27c73es0ag0` was live on the #1014 merge itself (`91e5f65f6`, `dep-dcc86g68bjmc73fih5g0`, finished 22:24Z), and `/health` returned 200. The later merges #1015 and #1016 change only `baby-mobile` and docs, so no newer API deploy was needed.
- This release deployed nothing.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `04c0e9a1-ad8f-4116-b857-842ee2fa416b`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 3 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 67, 66, 65, 64, 63, 62, 61, 60, 59, 58, 57, 56, 55, 53 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed).
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Log forms.
Log forms slide up to full height in one smooth motion. Close them with Close or a swipe down.

Contractions.
On the contraction timer, the Call button always sits in the same spot, right under Start/Stop.

Baby is here.
After you save "Baby is here", Today shows a "Welcome, [name]" card. "Photos of [name]" saves the baby's photos as a Moment shared with the family. "Hospital papers" opens the Birth record, which only parents can see. The Birth record page also lists the birth-day photos.

Family.
The Create family and join screens explain that new entries start shared, and that you can change this in Settings → Sharing.

Please check.
Try a tall form, like Blood pressure, with the on-screen keyboard. Does Save stay visible?
```

## Not done

No test, typecheck or simulator run was done for this release; #1014, #1015 and #1016 were gated through their own PRs, and CI on `e84511cb5` passed. The checks above are static (signing, entitlements and binary contents). The changes were not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 66 to 67.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b67-2026-12-09/` (`eas-build.log`, `eas-build-aborted-attempt.log`, `npm-ci.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `strings.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
