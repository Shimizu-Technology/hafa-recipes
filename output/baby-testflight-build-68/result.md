# Håfa Baby family build 1.2.0 (68) TestFlight record

**Build number: 68, as expected.** The load gate held. `npm ci` ran first; the 1-minute load read 18.03 right after it, so the build waited. It read 14.80 at 10:20:38 local, under the limit of about 15, and the build started at 10:20:43 (load 13.93) in one attempt. EAS logged "Incremented buildNumber from 67 to 68". This time the build ran in a background shell with a one-hour limit, and the build finished in about 9 minutes.

Purpose: put #1020 (the birth-day timeline) on Leon's and Kami's phones before labor. Kami is due 2026-12-10.
Build source commit: `84e8a2c56d68435bde7c268d077e6cc50262df68` (`origin/main`, the merge of #1020).
Previous family build: `1.2.0 (67)`.

## Build number

- App Store Connect's latest Håfa Baby build before this release was `1.2.0 (67)`, `VALID`. This upload is `1.2.0 (68)`.

## Build

- `npm ci` in `baby-mobile` first, then `EXPO_NO_CAPABILITY_SYNC=1 /opt/homebrew/bin/eas build -p ios --profile family --local --non-interactive` (Node 22.12.0), run from a clean detached worktree at the commit above. It succeeded on the first attempt. EAS production environment variables were read, not changed.

## IPA verification (`build-*.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (68) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged since 67) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (68) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (68) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (the `.care` profile) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` (unchanged) |

- All three targets are signed "iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", `TeamIdentifier=4T358A5S74`, `get-task-allow = false`.
- Widget entitlements: `application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`. Same as build 67. The widget's Info.plist has `BabyCareKeychainGroup = 4T358A5S74.com.shimizutechnology.hafababy.care`.
- Main app: `NSSupportsLiveActivities = true`, `ITSAppUsesNonExemptEncryption = false`, `aps-environment = production`, Time Sensitive notifications, the same App Group, and the keychain groups `.share` and `.care`. The share extension keeps the App Group and its `.share` keychain group.
- Production config: `EXConstants.bundle/app.config` has `healthAudience: "private-family"`. `main.jsbundle` (Hermes bytecode) contains the production API `https://recipe-api-x5na.onrender.com` once and exactly one `pk_live_` Clerk key. It has no `pk_test_` key; the only `pk_test_` and other bare `pk_live_` text is Clerk's own "expected format: pk_test_... or pk_live_..." error messages.
- Proof this build carries #1020. Each string below is in the source at `84e8a2c56` and absent from `baby-mobile` (tests excluded) at `84e8a2c56^1`, and was found in `main.jsbundle`:
  - From `lib/birth-day.ts`: "Left for the hospital", "Checked in", "Water broke", "Pushing started", "Going home" and "Log when you leave, check in and more", each once as UTF-8.
  - From `components/birth-day.tsx`: "From the first contraction you timed." and "When you left, checked in and labor started, as you log them." (once each, UTF-8), and "That couldn’t be deleted. Try again." (once, UTF-16LE because of the curly apostrophe).
  - From `app/birth-day.tsx`: "Tap each one as it happens. It keeps the time now, and you can change it after." and "Only a parent can see and change the birth day." (once each, UTF-8).
  - From `app/birth-record.tsx`: "Add or change the birth day" (once, UTF-8), plus the new `birth_step` field name.
  - "This baby isn’t on this phone." is also in the bundle, but it was already in `app/photos.tsx` before #1020, so it isn't counted as proof.
- `main.jsbundle` SHA-256: `7ce67cc2dbdb17d21c289496559866e77ece52f6d5be3b1756f61ca8c368a910`.

## API gate

- #1020 adds an optional `birth_step` field to journal entries on the API, so this build was attached only after the API that accepts it was live. At upload (00:33Z on Dec 9), service `srv-d4l28evgi27c73es0ag0` was still live on `91e5f65f6`, because the API CI job for `84e8a2c56` was queued and Render waits for checks to pass. So the build was uploaded and processed, but not attached.
- I read the Render API read-only once a minute. At 01:02:59Z it was live on the #1020 merge itself (`84e8a2c56`, `dep-dccag1uc6qcc73e1vrd0`, finished 01:02:05Z), and `/health` returned 200 (checked again at 01:03:13Z). That was 30 minutes after upload, inside the 90-minute window. The build was attached right after.
- This release deployed nothing; Render's auto-deploy of `main` did.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` at 00:33Z on Dec 9. The key was the EAS-managed App Store Connect API key (`[Expo] EAS Submit`), read from EAS in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo. That directory was deleted in a `finally` ("key dir removed: true"), and the key was never printed. Delivery UUID / ASC build id: `3f7e8e57-7e2c-489c-a390-9ffe7d253a32`. It gave the same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing state: **`VALID`** (about 2 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal), which now lists 68, 67, 66, 65 and earlier. Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false` (already set from the Info.plist, so no change was needed). What to Test was set while the build waited for the API gate and written again on attach.
- What to Test (`betaBuildLocalizations`, `en-US`; read back, and it matches):

```
Birth day.
From 37 weeks, Today has a "Birth day" row under "Baby's here?". The contraction timer also lists the birth-day steps under the session.

One tap.
Tap "Left for the hospital", "Checked in" or "Labor started" to save that step at the current minute. Undo is right there. "Labor started" can use the first contraction you timed.

More moments.
Water broke, Epidural, Pushing started and Going home are one tap each, or type your own.

Changing a step.
Tap a step you logged to change its time or delete it.

After the birth.
After "Baby is here", the Birth record shows the day in order, the birth with weight and length, and how long labor took.

Sharing.
Steps are shared with the other parent, never with caregivers. They work with no signal.
```

## Not done

No test, typecheck or simulator run was done for this release; #1020 was gated through its own PR. The checks above are static (signing, entitlements and binary contents). The change was not tried on a device from this build. This release made no API deploy, no migration and no production data writes. It made no App Store (non-TestFlight) submission, no external TestFlight submission, and no EAS environment variable or credential changes. The EAS remote build-number counter moved from 67 to 68.

## Teardown

Evidence is kept outside Git at `~/.local/state/verify/baby/release-b68-2026-12-09/` (`eas-build.log`, `npm-ci.log`, `altool-upload.log`, `ship.log`, `render-check.log`, `strings.log`, `what-to-test.txt`, `load-at-start.log`, `sha.txt`). The IPA and its extracted copy were deleted. No ASC key file or `baby-asc-*` directory remains. The build worktree was removed, and no `eas`, `xcodebuild` or `altool` process from this release is left running.
