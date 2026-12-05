# Håfa Baby family build 1.2.0 (50) TestFlight record

Purpose: put the new contraction timer on Leon's and Kami's phones before the Dec 10, 2026 due date.
Build source commit: `62e0fb6a804088f365afd348637102792beff1e3` (`origin/main`, merge of #896).
Release branch: `release/baby-family-build-50` (off `origin/main` `62e0fb6a`).
Previous family build: `1.2.0 (49)` (#848).

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (49)`, `VALID` (ASC build `19f94848-404f-49c6-be02-9a39ea629e77`).
- EAS remote iOS build number before this release: `49` (`eas build:version:get -p ios --profile family`).
- Mechanism: same as #848. `baby-mobile/eas.json` uses `appVersionSource: "remote"` with `autoIncrement` on the production profile (which `family` extends), and `baby-mobile/app.config.ts` has no `buildNumber`. The build incremented the remote number `49 → 50`. No repository file changed for the bump.

## Private release gate

- `eas.json` `family` profile: `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family`.
- `npx expo config` with `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family`: allowed.
- With `public`, `paid`, or unset: refused by `assertHealthRelease` (`Baby public/paid release blocked: record clinician review AND WHO chart permission in lib/health-release.cjs first.`).
- The built IPA's embedded `EXConstants.bundle/app.config` has `extra.healthAudience: private-family`.

## TestFlight Build & Verification

- **EAS Build:** `eas build -p ios --profile family --local` (eas-cli 19.1.0, Xcode 26.6). 1-minute load average `9.13` at build start (gate: under 15). Started 03:35, finished 03:43 ChST, exit 0. The project was archived without VCS (`EAS_NO_VCS` set by mistake); `baby-mobile/` is self-contained (own lockfile, no references outside the folder), and the IPA checks below match.
- **IPA Verification (`hafa-baby-1.2.0-50.ipa`):**
  - Main app: `com.shimizutechnology.hafababy` `1.2.0 (50)`
  - Share extension: `com.shimizutechnology.hafababy.share-extension` `1.2.0 (50)`
  - Production API URL: `https://recipe-api-x5na.onrender.com`
  - Production Clerk issuer: `clerk.hafa-recipes.com` (`pk_live`: 1, `pk_test`: 0)
  - Code signature: `TeamIdentifier=4T358A5S74`
  - New strings present in `main.jsbundle`: `Timing began`, `Call your pediatrician now`
- **TestFlight Upload & Distribution:**
  - Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file that was deleted in a `finally` (removal confirmed). Delivery UUID / ASC Build ID `437af1b1-0829-4312-9d25-6f4ebbdcbe24`. Same iOS 26.5 SDK warning (90725) as build 49.
  - Processing state: **`VALID`** (about 4 minutes after upload).
  - TestFlight group: **`Håfa Baby — Leon`** (internal group). Build beta state: internal `IN_BETA_TESTING`; external `READY_FOR_BETA_SUBMISSION` (not submitted).
  - What to Test:

    ```
    New in this build:
    • Contraction timer: the three numbers (how many, average length, average apart) at the top, this session's list right away, 'Timing began' and weeks+days, and a new L&D call sheet with Copy and Share. A pause over 2 hours starts a new session.
    • Timed contractions keep their times; you can still add a note.
    • Fever: logging 100.4°F / 38.0°C or higher for a baby under 12 weeks shows 'Call your pediatrician now' with the baby's doctor.
    • Doctor summary: one CDC newborn reference line while the baby is under 4 weeks.
    • Fits better on small iPhones.
    ```

## Repository Gates (`baby-mobile/`, at `62e0fb6a`)

- `npm test`: 161 test files, 3248 tests passed
- `npm run typecheck`: passed
- `npm run doctor`: 18/21 checks passed. The other 3 errored inside expo-doctor rather than reporting a finding: each runs `npm explain <pkg> --json` for a package that should be absent (`react-native-vector-icons`, `@unimodules/core`, `expo-cli`), and npm 10.9.4 exits 1 with "No dependencies found". Same result on Node 22.12.0 and 22.22.0.
- `npm run audit:runtime`: 0 unexpected findings
- `npm run export:all`: passed
- `npm run check:native-bundles`: passed

## Not done

No API deploy, no migration, no production data writes, no App Store submission, no external TestFlight submission, no EAS environment variable changes. No simulator QA was run for this build; the features shipped through their own PRs on `main`.

## Local Evidence & Teardown

- Evidence directory (kept outside Git): `~/.local/state/verify/baby/release-b50-2026-12-06/` (`load.log`, `eas-build.log`, `altool-upload.log`, `tf-attach.log`, `what-to-test.txt`).
- The IPA, its extracted copy, the EAS local working directory, and `baby-mobile/dist` were deleted after upload. The ephemeral key file and the `~/.private_keys` directory created for it were removed. `dev-lifecycle status` showed no active owned resources.
